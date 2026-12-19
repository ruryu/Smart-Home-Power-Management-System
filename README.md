# Pixel Home — Smart Home Energy & Comfort Automation

[GitHub repository](https://github.com/ruryu/Smart-Home-Power-Management-System) · [Start with Docker](#5-how-to-run) · [Test in the browser](#4-testing-guide) · [API reference](docs/api.md) · [Team](#6-team-contributions)

## 1. Problem & Scope

Residents of homes with limited electrical capacity may exceed their power limit when several appliances run together. Pixel Home simulates one household so residents can see which appliances are running, how much power they use and why the system adjusts them.

Users can configure rooms and appliances, control power and priority, and inspect warnings and decisions. The simulation controls let a teaching assistant change temperature and capacity, trigger faults and reset the home.

### Target users

- **Residents** of a single household with a limited power capacity, who switch appliances on and off and want to know why an appliance is not running at full power.
- **Testers and teaching assistants**, who use the simulation controls to reproduce events, boundary conditions and faults, then verify the system's responses.

### Major features

| Feature | What the user can do |
|---|---|
| Home configuration | Create, rename and delete rooms. Add, edit and delete appliances with rated power, adjustment method and order. |
| Monitoring | See household total, power limit, indoor temperature and each appliance's state, actual power and reason, refreshed about every two seconds. |
| Automatic power management | Overload adjustment (B1), automatic restoration (B2), comfort protection (B3), user priority (B4) and fault isolation (B5), specified in Section 3. |
| Warnings and decision log | See warnings for system adjustments, unresolved overloads, comfort protection and faults, and a time-ordered log of every system decision with its rule and reason. |
| Simulation interface | Change indoor temperature and power limit, report an abnormal power reading, repair a faulted appliance and reset the home to a known state. |

**Out of scope.** Physical sensors and switching, electrical safety protection, user accounts, multiple households or users, cloud synchronization, scheduling and electricity billing.

## 2. System Architecture & Domain Model

| Component | Responsibility |
|---|---|
| Frontend · HTML, CSS, JavaScript, Canvas | Draws the house, handles movement and controls, and refreshes status about every two seconds while the page is active. |
| Backend · NestJS, TypeScript | Serves the website, validates requests, evaluates power rules and records decisions. |
| Database · SQLite | Stores settings, rooms, appliances and decisions. The backend creates the schema and seeds a new database on first startup. |

When a user changes an appliance or an environmental setting, the backend evaluates the affected rules and saves the resulting states and decisions. The frontend displays the updated household total, appliance states and warnings.

```mermaid
flowchart LR
    UI["Browser<br/>frontend/pixel"] -- "REST /api (JSON)" --> API
    subgraph Backend["NestJS backend"]
        API["Controllers<br/>rooms · appliances · status<br/>simulation · decisions"] --> PM["PowerManagementService"]
        PM --> RULES["rules/evaluate.ts<br/>B1–B4 pure functions"]
        PM --> REPO["Repositories<br/>home · rooms · appliances · decisions"]
        API --> REPO
    end
    REPO --> DB[("SQLite<br/>shpms.db")]
```

### Backend modules

| Module (`backend/src/…`) | Responsibility |
|---|---|
| `rooms/` | Room CRUD. Rejects duplicate names and deletion of rooms that still contain appliances. |
| `appliances/` | Appliance listing, creation and editing, plus the appliance repository used by other modules. |
| `power-management/` | Power and priority requests, appliance deletion, fault reports and repairs. `PowerManagementService` updates the user's request, then calls `rules/evaluate.ts` to recompute every appliance's state. |
| `power-management/rules/` | Pure functions with no database access: `evaluate.ts` (B1–B4), `power.ts` (actual power and totals) and `priority.ts` (minimum required power for B4). Unit-tested on their own. |
| `simulation/` | Testing interface: reset, indoor temperature and power limit. Reports and repairs are delegated to `PowerManagementService`. |
| `status/` | Builds the combined status the frontend polls: totals, limit, temperature, rooms, appliances and warnings. |
| `decisions/` | Stores and lists decision records. |
| `home/` | Reads and writes the household settings (`home_state`). |
| `database/` | Opens SQLite, applies `schema.sql` and migrations and seeds the initial home when the database is empty. |
| `common/` | Request validation, the unified error format and Swagger helpers. |

### Interaction flow

Every operation that can change power usage follows the same path inside one database transaction:

1. The controller validates the request. `PowerManagementService` records the user's intent, such as `requestedOn` or `priorityOrder`, or `SimulationService` stores the new temperature or limit.
2. `evaluate()` recomputes all appliance states in a fixed order: apply user requests → B3 comfort protection → B1 overload adjustment → B4 priority revocation (only after temperature or limit changes) → B2 restoration → report unresolved overload.
3. The new states and the decisions produced by the rules are saved.
4. Power, priority and simulation requests return the full status, so the frontend updates immediately without waiting for its next poll.

Creating or editing an appliance only changes configuration. A new appliance starts off, so it does not trigger reevaluation.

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

### Appliance states and transitions

| State | `requestedOn` | Actual power | Meaning |
|---|---|---|---|
| `off` | false | 0 W | Switched off by the user, or just repaired |
| `on` | true | Rated power | Running normally |
| `delayed` | true | 0 W | Requested on but suspended by B1 |
| `reduced` | true | Reduced power | Running at reduced power because of B1 |
| `faulted` | false | 0 W | Isolated by B5. It cannot start or receive priority until repaired. |

```mermaid
stateDiagram-v2
    [*] --> off
    off --> on: user switches on
    on --> delayed: B1 overload (delay)
    on --> reduced: B1 overload (reduce, B3 inactive)
    delayed --> on: B2 restore / B4 priority granted
    reduced --> on: B2 restore / B3 temp > 28°C / B4 priority granted
    on --> off: user switches off
    delayed --> off: user switches off
    reduced --> off: user switches off
    off --> faulted: B5 reading > 150%
    on --> faulted: B5 reading > 150%
    delayed --> faulted: B5 reading > 150%
    reduced --> faulted: B5 reading > 150%
    faulted --> off: repair
```

| From | Event or condition | To | Rule |
|---|---|---|---|
| `off` | User switches on and no unresolved overload exists | `on`, then possibly `delayed` or `reduced` in the same evaluation if the total exceeds the limit | — / B1 |
| `off` | User switches on during an unresolved overload | `off` (request rejected, `UNRESOLVED_OVERLOAD`) | B1 |
| `faulted` | User switches it on or requests priority | No change (request rejected, `APPLIANCE_FAULTED`) | B5 |
| `on` | Total exceeds the limit, the appliance is adjustable, not prioritized and not comfort-protected, and it is next in adjustment order | `delayed` or `reduced` | B1 |
| `delayed` / `reduced` | Still requested on and restoring keeps the total ≤ limit − 200 W | `on` | B2 |
| `reduced` | Indoor temperature rises above the comfort threshold (28°C) | `on` | B3 |
| `delayed` / `reduced` | User priority is granted | `on` | B4 |
| `on`, `delayed`, `reduced` | User switches off | `off` (pending request cancelled, priority kept) | — |
| Any except `faulted` | Reported reading > 150% of rated power | `faulted` (request and priority cleared) | B5 |
| `faulted` | Repair | `off` | B5 |

Every system-initiated transition writes a decision record with the rule, action and reason, and the appliance's `reason` field explains its current state on the card.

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

Each scenario lists its initial condition, the actions to perform and the expected behavior. The table below shows which scenarios cover each rule.

| Behavior | Scenarios |
|---|---|
| B1 Overload adjustment | T1, T3, T4 |
| B2 Automatic restoration | T2, T3 |
| B3 Comfort protection | T4, T7 |
| B4 User priority | T5, T6, T7, T8 |
| B5 Fault isolation and repair | T9 |
| Configuration and reset | T10 |

| Test | Initial condition | Actions | Expected behavior |
|---|---|---|---|
| **T1 · Overload** (B1) | Initial home after reset (1,600 W / 5,000 W). | Start Oven, then Water Heater. | Requested demand reaches 6,600 W. Oven is delayed. Actual demand is **4,600 W**. |
| **T2 · Restoration** (B2) | End of T1, without resetting: Oven delayed, Water Heater on, 4,600 W. | Switch off Water Heater. | Oven resumes at 2,000 W. Total demand becomes **3,600 W**. |
| **T3 · Restoration skips loads that do not fit** (B1, B2) | Initial home after reset. | Start Washing Machine, Oven, then Water Heater. Then switch off the Air Conditioner. | After Water Heater starts, Washing Machine and Oven are delayed and the total is **4,600 W**. After the Air Conditioner is off, the total drops to 3,300 W. Restoring Oven would reach 5,300 W, above the 4,800 W restore threshold, so it is skipped and stays delayed. Washing Machine resumes. Total demand is **3,800 W**. |
| **T4 · Comfort** (B1, B3) | Initial home after reset. | Lower the limit to 1,000 W. Set 28°C, then 29°C. Try to start Oven. | At 1,000 W and 28°C the Air Conditioner stays reduced at 800 W. At 29°C it returns to 1,300 W. Total demand is **1,600 W**, exceeding the limit by **600 W**. Oven is blocked. |
| **T5 · Priority accepted** (B4) | Initial home after reset. | Start Oven and grant it priority, then start Water Heater. | Oven stays on. Water Heater is delayed. Total demand is **3,600 W**. |
| **T6 · Priority rejected** (B4) | Initial home after reset. | Start Water Heater and prioritize it. Request priority for Oven while Oven is off. | Required power is 6,100 W. The system reports a **1,100 W** shortage. Only Water Heater retains priority. |
| **T7 · Priority revoked** (B3, B4) | Initial home after reset. | Start Water Heater and prioritize it. Start Washing Machine and prioritize it. Raise the temperature to 29°C. | The Air Conditioner returns to full power. Washing Machine loses priority and is delayed. Water Heater retains priority. Total demand is **4,600 W**. |
| **T8 · Priority revoked on restart** (B4) | Initial home after reset. | Start Water Heater and prioritize it. Switch it off. Its card still shows priority. Lower the limit to 3,000 W. Switch Water Heater on again. | While off, Water Heater keeps its priority and the total stays **1,600 W**. On restart, the decision log shows its priority revoked with a **1,100 W** shortage. It is then handled as a normal request and delayed. Total demand remains **1,600 W**. |
| **T9 · Fault and repair** (B5) | Initial home after reset. | Start Water Heater and prioritize it. In its card, expand **測試：模擬用電／修復**. Enter 4,500 W and click **送出**. Repeat with 4,501 W. Check the card, click **修復**, then restart it manually. | At 4,500 W the heater stays on at 3,000 W. At 4,501 W it faults, loses priority and cannot start. Total falls to **1,600 W**. Repair leaves it off without priority. Manual restart restores **4,600 W**. |
| **T10 · Configuration and reset** | Initial home after reset. | In **管理**, create Study and add Study Lamp at 100 W with 不可調整. Try deleting Study. Turn on the lamp, then reset the home. | The new lamp starts off. Occupied-room deletion is blocked. Switching on the lamp raises demand to **1,700 W**. Reset removes both additions and restores the initial values and empty log. |

### Automated tests

The backend also has automated tests for the same rules: unit tests for the pure rule functions and end-to-end tests that call the API against an in-memory database. They need Node.js 22, so see Section 5 for how to run them. The TA does not need them to verify the system through the website.

## 5. How to Run

Install and start **Docker Desktop with Docker Compose**. The first build needs internet access. Use a desktop browser wider than 900 px to see the appliance list.

1. Extract the ZIP, or clone the repository, and open a terminal in the folder containing `docker-compose.yml` and `Dockerfile`.
2. Build and start the application.

   ```bash
   docker compose up --build -d
   ```

3. Once the service starts, open [http://localhost:3000/](http://localhost:3000/). The browser redirects to the pixel house. SQLite initializes automatically.
4. Open **測試介面** in the bottom toolbar and follow Section 4. Previous data persists across restarts, so reset only when you want to clear it.

To stop the application, run `docker compose down`. To also delete the stored data, run `docker compose down -v`. The next start seeds the initial home again.

### Configuration

No configuration is required. The defaults are:

| Setting | Default | Where to change it |
|---|---|---|
| Host port | `3000` | If port 3000 is in use, change `"3000:3000"` to, for example, `"8080:3000"` in `docker-compose.yml`, then open `http://localhost:8080/`. |
| `DATABASE_PATH` | `/app/data/shpms.db` in Docker, stored in the `app-data` volume. `data/shpms.db` under `backend/` when run locally. | Environment variable. The directory is created automatically. |
| `PORT` | `3000` | Environment variable for the backend process. |

Initial data needs no manual step. On startup the backend creates the schema from `backend/src/database/schema.sql`, applies migrations and seeds the initial home from Section 2 if the database is empty. **測試介面 → 重置家園** restores that state at any time.

### Running without Docker (optional)

Requires **Node.js 22** and npm.

```bash
cd backend
npm ci
npm run build
npm run start:prod      # serves the website and API at http://localhost:3000/
```

Run the automated tests from `backend/`:

```bash
npm test                # unit tests for the rule functions
npm run test:e2e        # end-to-end API tests on an in-memory database
npm run lint
```

### API documentation

- [`docs/api.md`](docs/api.md) is the API specification shared by the frontend and backend. It covers request and response formats, error codes and every endpoint.
- While the service is running, open [http://localhost:3000/api/docs](http://localhost:3000/api/docs) to browse and try every endpoint in Swagger UI. The OpenAPI JSON is at [http://localhost:3000/api/docs-json](http://localhost:3000/api/docs-json).

## 6. Team Contributions


| Item | 113502004 柯翔崑 | 113502534 徐繹勝 |
|---|:---:|:---:|
| Project proposal | ■ | ■ |
| Behavior rule design (B1–B5) | ■ | ☐ |
| API specification (`docs/api.md`) | ■ | ☐ |
| Database schema, migration and seed data | ■ | ☐ |
| Room management API | ■ | ☐ |
| Appliance management API | ■ | ☐ |
| Power rules engine: overload adjustment and restoration (B1, B2) | ■ | ☐ |
| Comfort protection (B3) | ■ | ☐ |
| User priority (B4) | ■ | ☐ |
| Fault isolation and repair (B5) | ■ | ☐ |
| Decision log | ■ | ☐ |
| Simulation / testing interface API | ■ | ■ |
| Error handling and request validation | ■ | ☐ |
| Swagger documentation | ■ | ☐ |
| Unit tests | ■ | ☐ |
| End-to-end tests | ■ | ☐ |
| Frontend: pixel house, movement and appliance cards | ■ | ☐ |
| Frontend: management, simulation and decision-log panels | ■ | ☐ |
| Docker setup | ☐ | ☐ |
| Project specification document (README) | ■ | ■ |
| Testing guide and scenario verification | ■ | ■ |
