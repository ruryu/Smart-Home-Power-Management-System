import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { createApp } from './create-app.js';

type ApplianceStatus = { id: number; state: string; priorityOrder: number | null; reason: string | null };

describe('使用者優先 (e2e)', () => {
  let app: INestApplication<App>;

  const setPower = (id: number, on: boolean) =>
    request(app.getHttpServer()).put(`/api/appliances/${id}/power`).send({ on });
  const setPriority = (id: number | string, enabled: unknown) =>
    request(app.getHttpServer()).put(`/api/appliances/${id}/priority`).send({ enabled });
  const stateOf = (body: { appliances: ApplianceStatus[] }, id: number) =>
    body.appliances.find((appliance) => appliance.id === id)!;

  beforeEach(async () => {
    app = await createApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('指定優先後，被延後的裝置恢復，改延後其他裝置', async () => {
    await setPower(4, true);
    const delayed = await setPower(5, true);
    expect(stateOf(delayed.body, 5).state).toBe('delayed');

    const res = await setPriority(5, true).expect(200);
    expect(stateOf(res.body, 5)).toMatchObject({ state: 'on', priorityOrder: 1, reason: '已指定為優先，維持正常運轉' });
    expect(stateOf(res.body, 4).state).toBe('delayed');
    expect(res.body.totalPower).toBe(3600);
  });

  it('Proposal 範例：熱水器已是優先時再指定烤箱，不足 1100W', async () => {
    await setPower(4, true);
    await setPriority(4, true).expect(200);

    const res = await setPriority(5, true).expect(409);
    expect(res.body).toEqual({
      code: 'INSUFFICIENT_POWER',
      message: '指定為優先後一定會超過上限，不足 1100W',
      details: { shortfall: 1100 },
    });
  });

  it('優先的順序依指定先後遞增', async () => {
    await setPriority(6, true).expect(200);
    const res = await setPriority(4, true).expect(200);
    expect(stateOf(res.body, 6).priorityOrder).toBe(1);
    expect(stateOf(res.body, 4).priorityOrder).toBe(2);
  });

  it('取消優先後，超標時會被調整', async () => {
    await setPower(4, true);
    await setPower(5, true);
    await setPriority(5, true);
    const res = await setPriority(5, false).expect(200);
    // 取消後總用電還在上限內，所以烤箱維持開啟
    expect(stateOf(res.body, 5)).toMatchObject({ state: 'on', priorityOrder: null });
    expect(stateOf(res.body, 4).state).toBe('delayed');
  });

  it('重複傳相同的值不算錯誤', async () => {
    await setPriority(6, true).expect(200);
    const res = await setPriority(6, true).expect(200);
    expect(stateOf(res.body, 6).priorityOrder).toBe(1);
    await setPriority(5, false).expect(200);
  });

  it('enabled 不是 boolean 回傳 400', async () => {
    const res = await setPriority(5, 1).expect(400);
    expect(res.body.details).toEqual(['enabled 必須是 true 或 false']);
  });

  it('裝置不存在回傳 404', async () => {
    const res = await setPriority(99, true).expect(404);
    expect(res.body.code).toBe('APPLIANCE_NOT_FOUND');
  });

  const setLimit = (powerLimit: number) =>
    request(app.getHttpServer()).put('/api/simulation/power-limit').send({ powerLimit });
  const reportHeater = (power: number) =>
    request(app.getHttpServer()).post('/api/simulation/appliances/4/usage').send({ power });
  const decisions = async () =>
    (await request(app.getHttpServer()).get('/api/decisions?limit=50').expect(200)).body as
      { rule: string; action: string; applianceId: number }[];

  it('拒絕優先會記錄原因，既有優先與電器狀態不受影響', async () => {
    await setPower(4, true).expect(200);
    const before = await setPriority(4, true).expect(200);
    await setPriority(5, true).expect(409);
    const after = await request(app.getHttpServer()).get('/api/status').expect(200);
    expect(after.body).toEqual(before.body);
    expect((await decisions())[0]).toMatchObject({
      rule: 'B4', action: 'priority-reject', applianceId: 5, reason: expect.stringContaining('1100W'),
    });
  });

  it('最低需求 6100W：少 1W 拒絕，剛好相等接受並降載冷氣', async () => {
    await setLimit(6099).expect(200);
    await setPower(4, true).expect(200);
    await setPriority(4, true).expect(200);
    const rejected = await setPriority(5, true).expect(409);
    expect(rejected.body.details).toEqual({ shortfall: 1 });
    await setLimit(6100).expect(200);
    await setPriority(5, true).expect(200);
    const result = await setPower(5, true).expect(200);
    expect(result.body.totalPower).toBe(6100);
    expect(result.body.unresolvedOverload).toBeNull();
    expect(stateOf(result.body, 3).state).toBe('reduced');
    expect(stateOf(result.body, 5)).toMatchObject({ state: 'on', priorityOrder: 2 });
  });

  it('降低上限只撤銷最近且可調整的優先，重複套用不重複撤銷', async () => {
    await setPower(5, true).expect(200);
    await setPriority(5, true).expect(200);
    await setPower(6, true).expect(200);
    await setPriority(6, true).expect(200);
    const result = await setLimit(3500).expect(200);
    expect(stateOf(result.body, 5)).toMatchObject({ state: 'on', priorityOrder: 1 });
    expect(stateOf(result.body, 6)).toMatchObject({ state: 'delayed', priorityOrder: null });
    expect(result.body.totalPower).toBe(3100);
    await setLimit(3500).expect(200);
    expect((await decisions()).filter(d => d.action === 'priority-revoke')).toEqual([
      expect.objectContaining({ rule: 'B4', applianceId: 6 }),
    ]);
  });

  it('關機期間上限降低，重新開機時撤銷不可行的優先，不需再次套用上限', async () => {
    await setPriority(4, true).expect(200);
    await setLimit(2000).expect(200);
    const result = await setPower(4, true).expect(200);
    expect(stateOf(result.body, 4)).toMatchObject({ state: 'delayed', priorityOrder: null, requestedOn: true });
    expect(result.body.totalPower).toBe(1600);
    expect(result.body.unresolvedOverload).toBeNull();
    expect(await decisions()).toContainEqual(expect.objectContaining({ action: 'priority-revoke', applianceId: 4 }));
  });

  it('150% 保留優先，超過才撤銷，故障期間不能再申請且重複回報不重複撤銷', async () => {
    await setPower(4, true).expect(200);
    await setPriority(4, true).expect(200);
    const edge = await reportHeater(4500).expect(200);
    expect(stateOf(edge.body, 4)).toMatchObject({ state: 'on', priorityOrder: 1 });
    const fault = await reportHeater(4501).expect(200);
    expect(stateOf(fault.body, 4)).toMatchObject({ state: 'faulted', priorityOrder: null, requestedOn: false });
    await reportHeater(4501).expect(200);
    const rejected = await setPriority(4, true).expect(409);
    expect(rejected.body.code).toBe('APPLIANCE_FAULTED');
    expect((await decisions()).map(d => d.action)).toEqual(['fault', 'priority-revoke', 'priority-accept']);
  });

  it('修復不復活舊優先，不可繞過烤箱和熱水器同時優先的限制', async () => {
    await setPower(4, true).expect(200);
    await setPriority(4, true).expect(200);
    await reportHeater(4501).expect(200);
    await setPriority(5, true).expect(200);
    const repaired = await request(app.getHttpServer()).post('/api/simulation/appliances/4/repair').expect(200);
    expect(stateOf(repaired.body, 4)).toMatchObject({ state: 'off', requestedOn: false, priorityOrder: null });
    await setPower(5, true).expect(200);
    const result = await setPower(4, true).expect(200);
    expect(result.body.totalPower).toBe(3600);
    expect(result.body.unresolvedOverload).toBeNull();
    expect(stateOf(result.body, 4)).toMatchObject({ state: 'delayed', priorityOrder: null });
    expect(stateOf(result.body, 5).state).toBe('on');
    const rejected = await setPriority(4, true).expect(409);
    expect(rejected.body.details.shortfall).toBe(1100);
    await setPriority(5, false).expect(200);
    const accepted = await setPriority(4, true).expect(200);
    expect(stateOf(accepted.body, 4).state).toBe('on');
    expect(accepted.body.totalPower).toBe(4600);
  });

  it('關機保留的優先剛好可行時不撤銷', async () => {
    await setPriority(4, true).expect(200);
    await setLimit(4100).expect(200);
    const result = await setPower(4, true).expect(200);
    expect(stateOf(result.body, 4)).toMatchObject({ state: 'on', priorityOrder: 1 });
    expect(result.body.totalPower).toBe(4100);
    expect((await decisions()).some(d => d.action === 'priority-revoke')).toBe(false);
  });
});
