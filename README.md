# Pixel Home — Smart Home Energy & Comfort Automation

[Start with Docker](#5-how-to-run) · [Test in the browser](#4-testing-guide)

## 1. Problem & Scope

Residents of homes with limited electrical capacity may exceed their power limit when several appliances run together. Pixel Home simulates one household so residents can see which appliances are running, how much power they use and why the system adjusts them.

Users can configure rooms and appliances, control power and priority, and inspect warnings and decisions. The simulation controls let a teaching assistant change temperature and capacity, trigger faults and reset the home.

**Out of scope.** Physical sensors and switching, electrical safety protection, user accounts, multiple households or users, cloud synchronization, scheduling and electricity billing.

## 2. System Architecture & Domain Model

| Component | Responsibility |
|---|---|
| Frontend · HTML, CSS, JavaScript, Canvas | Draws the house, handles movement and controls, and refreshes status about every two seconds while the page is active. |
| Backend · NestJS, TypeScript | Serves the website, validates requests, evaluates power rules and records decisions. |
| Database · SQLite | Stores settings, rooms, appliances and decisions. The backend creates the schema and seeds a new database on first startup. |

When a user changes an appliance or an environmental setting, the backend evaluates the affected rules and saves the resulting states and decisions. The frontend displays the updated household total, appliance states and warnings.

### Domain model

- **Household** — `home_state` stores the power limit, indoor temperature and comfort threshold.
- **Room** — Each room has a unique, nonempty name and contains zero or more appliances. Only empty rooms can be deleted.
- **Appliance** — Each appliance belongs to one room. It stores its rated power, adjustment method and order, requested and actual states, and priority order. Rated power must be a positive integer. Reduced power, when required, must be a positive integer below rated power.
- **Decision** — Each record stores the time, rule, action, reason and optional appliance reference. Deleting an appliance preserves its decision history.

### Initial home

After reset, the home has **six rooms, six appliances, 1,600 W in use, a 5,000 W limit and an indoor temperature of 26°C**. Living Room B and Bedrooms A and B start empty.

| Appliance | Room | Rated power | Initial state | Adjustment order |
|---|---|---:|---|---|
| Refrigerator 冰箱 | Kitchen | 200 W | On | Never adjusted |
| Lights 電燈 | Living Room A | 100 W | On | Never adjusted |
| Washing Machine 洗衣機 | Bathroom | 500 W | Off | 1 · Delay |
| Oven 烤箱 | Kitchen | 2,000 W | Off | 2 · Delay |
| Water Heater 熱水器 | Bathroom | 3,000 W | Off | 3 · Delay |
| Air Conditioner 冷氣 | Living Room A | 1,300 W | On | 4 · Reduce to 800 W |

## 3. Behavior Specification

The household total uses **actual power**. An appliance requested on can be running at rated power (`on`), running at reduced power (`reduced`) or temporarily suspended (`delayed`). Delayed, switched-off (`off`) and isolated (`faulted`) appliances draw 0 W.

### B1 — Overload adjustment 超標調整

When actual demand exceeds the limit, adjust eligible running appliances in the order shown above until demand fits. New adjustable appliances come last. Skip prioritized and comfort-protected loads. If demand still exceeds the limit, display the excess in watts and reject new power-on requests until the overload clears.

### B2 — Automatic restoration 自動恢復

Consider delayed and reduced appliances in reverse adjustment order. Restore each only if it is still requested on and the resulting total is **at most the limit minus 200 W**. Skip candidates that do not fit and continue to the next one. Do not restore a load adjusted in the same evaluation. Switching it off cancels its pending request.

### B3 — Comfort protection 舒適保護

When indoor temperature is **above 28°C**, restore all reduced appliances to rated power and prevent further reduction. This applies to every appliance configured as 可降載, initially only the Air Conditioner. Other eligible appliances may be delayed. At exactly 28°C, protection is inactive.

### B4 — User priority 使用者優先

Grant priority if the minimum required power is within the limit. Ignore faulted devices and count each remaining appliance once.

- Count the candidate and existing priorities at rated power, even when switched off.
- For other appliances requested on, count fixed loads at rated power, reducible loads at reduced power or rated power under B3, and delayable loads at 0 W.
- All remaining appliances count as 0 W.

A rejected request leaves states unchanged and reports the shortage in watts. Accepted priority restores a delayed or reduced appliance but does not start an off appliance. Cancelling priority triggers reevaluation.

If a temperature or limit change causes an overload that ordinary adjustment cannot resolve, revoke the newest eligible running priority first. Switching off preserves priority. On restart, an infeasible reservation is revoked before the normal start request is evaluated.

### B5 — Fault isolation and repair 故障處理

A reported reading **above 150% of rated power** isolates the appliance, clears its power request and priority, and triggers reevaluation. A reading at or below the threshold leaves normal consumption unchanged. A faulted appliance cannot start or receive priority. Repair returns it to `off`. Power and priority must be requested again.

## 4. Testing Guide

All tests use the website. No manual API calls are required.

1. Open **測試介面 → 重置家園** and confirm before each test **except T2**, which continues T1. Reset clears added rooms, appliances and decision history. Check the initial values in Section 2.
2. In the corridor, click an appliance in the top-right list or on the map. Its card opens automatically on arrival. If walking manually with WASD or arrow keys, press **E** when nearby. Pressing E again closes the card. Reload the page to return to the entrance without resetting the home.
3. Use **開啟 / 關閉** for power and **設為優先 / 取消優先** for priority. In **測試介面**, click **套用** after changing either temperature or the power limit.
4. Check the top-left display and appliance card after each action. Reopen **決策紀錄** to inspect the latest decisions using the Chinese rule names in Section 3.

| Test | Starting point and actions | Expected result |
|---|---|---|
| **T1 · Overload** | Reset. Start Oven, then Water Heater. | Requested demand reaches 6,600 W. Oven is delayed. Actual demand is **4,600 W**. |
| **T2 · Restoration** | Continue T1 without resetting. Switch off Water Heater. | Oven resumes at 2,000 W. Total demand becomes **3,600 W**. |
| **T3 · Comfort** | Reset. Lower the limit to 1,000 W. Set 28°C, then 29°C. Try to start Oven. | At 28°C the Air Conditioner stays at 800 W. At 29°C it returns to 1,300 W. Total demand is **1,600 W**, exceeding the limit by **600 W**. Oven is blocked. |
| **T4 · Priority accepted** | Reset. Start Oven, grant it priority, then start Water Heater. | Oven stays on. Water Heater is delayed. Total demand is **3,600 W**. |
| **T5 · Priority rejected** | Reset. Start and prioritize Water Heater. Request priority for Oven while it is off. | Required power is 6,100 W. The system reports a **1,100 W** shortage. Only Water Heater retains priority. |
| **T6 · Priority revoked** | Reset. Start and prioritize Water Heater. Start and prioritize Washing Machine. Raise the temperature to 29°C. | The Air Conditioner returns to full power. Washing Machine loses priority and is delayed. Water Heater retains priority. Total demand is **4,600 W**. |
| **T7 · Fault and repair** | Reset. Start and prioritize Water Heater. In its card, expand **測試：模擬用電／修復**. Enter 4,500 W and click **送出**. Repeat with 4,501 W. Check the card, click **修復**, then restart it manually. | At 4,500 W the heater stays on at 3,000 W. At 4,501 W it faults, loses priority and cannot start. Total falls to **1,600 W**. Repair leaves it off without priority. Manual restart restores **4,600 W**. |
| **T8 · Configuration and reset** | Reset. In **管理**, create Study and add Study Lamp at 100 W with 不可調整. Try deleting Study. Turn on the lamp, then reset the home. | The new lamp starts off. Occupied-room deletion is blocked. Switching on the lamp raises demand to **1,700 W**. Reset removes both additions and restores the initial values and empty log. |

## 5. How to Run

Install and start **Docker Desktop with Docker Compose**. The first build needs internet access. Use a desktop browser wider than 900 px to see the appliance list.

1. Extract the ZIP and open a terminal in the folder containing `docker-compose.yml` and `Dockerfile`.
2. Build and start the application.

   ```bash
   docker compose up --build -d
   ```

3. Once the service starts, open [http://localhost:3000/](http://localhost:3000/). The browser redirects to the pixel house. SQLite initializes automatically.
4. Open **測試介面** in the bottom toolbar and follow Section 4. Previous data persists across restarts, so reset only when you want to clear it.


