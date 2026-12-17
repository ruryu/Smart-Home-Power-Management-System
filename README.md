# Smart Home Energy & Comfort Automation: Pixel Home

This project is a web-based smart home simulator with a playable pixel-art house, appliance controls, automatic power management, and reproducible test scenarios. Physical smart-home hardware is not required.

- Application: http://localhost:3000 (automatically opens `/pixel/`)
- API documentation: http://localhost:3000/api/docs
- Testing interface: Open the **「測試介面」** button in the application's bottom toolbar.

The interface uses Traditional Chinese labels. This document reproduces those labels only when identifying an exact control; the technical explanation uses English terminology consistently.

## 1. Problem & Scope

### Problem

Multiple appliances operating at the same time can exceed a household's power limit. A useful smart home must therefore respond to changing demand, explain its decisions, and allow users to observe the results.

### Target users

Household residents who want to monitor and control appliances, and teaching assistants who need to reproduce and verify the automated behaviors.

### Implemented features

- A continuous pixel-art house rendered with HTML Canvas, including rooms, furniture, a movable character, and interactive appliances.
- Character movement using WASD or arrow keys; click-to-walk navigation; appliance interaction using E when nearby.
- Appliance monitoring and control, including requested power, actual operating state, current power, priority, and adjustment reasons.
- Automatic power management under a configurable household power limit (rules B1–B5).
- Room and appliance management: create and rename rooms, create appliances, rename appliances, and move appliances to other rooms. Empty rooms can be deleted.
- A simulation interface for changing indoor temperature, changing the power limit, reporting abnormal appliance usage, repairing faults, and resetting the system.
- Warnings and a decision log showing the system's responses.

To rename, move or delete an appliance, open its card and expand **「管理」**. Deleting an appliance recalculates demand and may restore another device. Replace an appliance to change its rated power.

### Out of scope

Physical sensors, actual electrical switching, user accounts, cloud synchronization, energy-price forecasting, and production-grade electrical safety controls. Power readings and environmental conditions are simulated.

## 2. System Architecture & Domain Model

### System components

| Component | Technology | Responsibility |
|---|---|---|
| Frontend | HTML, CSS, JavaScript, HTML Canvas | Render the house, handle movement and appliance interactions, display warnings and decisions, and provide the simulation interface. |
| Backend | NestJS, TypeScript | Expose REST APIs, validate requests, apply automation rules, and record decisions. |
| Database | SQLite | Store household settings, rooms, appliances, and the decision log. |
| Deployment | Docker Compose | Start the application and persist the database in a Docker volume. |

The backend serves the frontend and exposes `/api/*` endpoints on the same host. The frontend refreshes system status approximately every two seconds. Docker Compose exposes port `3000` by default.

### Domain model

| Entity | Key fields | Relationship or purpose |
|---|---|---|
| `home_state` | `power_limit`, `indoor_temperature`, `comfort_threshold` | Stores household-wide settings. |
| `rooms` | `id`, `name` | Each room can contain multiple appliances. |
| `appliances` | `room_id`, `rated_power`, `reduced_power`, `adjustment`, `adjustment_order`, `requested_on`, `state`, `priority_order` | Each appliance belongs to one room. Its requested state can differ from its actual state. |
| `decisions` | `created_at`, `rule`, `appliance_id`, `action`, `reason` | Records automated decisions and fault events. |

An appliance has one of five states:

| State | Meaning | Power consumption |
|---|---|---|
| `off` | Switched off | 0 W |
| `on` | Operating normally | Rated power |
| `delayed` | Temporarily suspended to reduce demand | 0 W |
| `reduced` | Operating at reduced power | Configured reduced power |
| `faulted` | Isolated after abnormal usage | 0 W |

### Initial configuration

The database is initialized on first startup. Using **「重置家園」** restores the same configuration.

| Room | Appliance | Rated power | Reduced power | Initial state | Adjustment |
|---|---|---:|---:|---|---|
| Kitchen | Refrigerator | 200 W | — | `on` | None |
| Living Room A | Lights | 100 W | — | `on` | None |
| Living Room A | Air Conditioner | 1,300 W | 800 W | `on` | Reduce, order 4 |
| Bathroom | Water Heater | 3,000 W | — | `off` | Delay, order 3 |
| Kitchen | Oven | 2,000 W | — | `off` | Delay, order 2 |
| Bathroom | Washing Machine | 500 W | — | `off` | Delay, order 1 |

There are six initial rooms: Living Room A, Living Room B, Bedroom A, Bedroom B, Kitchen, and Bathroom. The initial power limit is **5,000 W**, indoor temperature is **26°C**, comfort threshold is **28°C**, and total consumption is **1,600 W**.

## 3. Behavior Specification

The backend evaluates rules B1–B5 whenever a relevant state or environmental condition changes. Appliance states, household consumption, warnings, and decision records are visible through the application.

| Rule | Condition | System response |
|---|---|---|
| **B1: Overload adjustment** | Household consumption exceeds the power limit. | Adjust eligible operating appliances in ascending adjustment order. A delay reduces consumption to 0 W; a reduction changes consumption to the configured reduced power. If demand remains above the limit, display an unresolved-overload warning and reject new power-on requests while the overload persists. |
| **B2: Automatic restoration** | Consumption decreases or the power limit increases. | Consider previously adjusted appliances in reverse adjustment order. Restore an appliance only when total power after restoration is no greater than **power limit minus 200 W**. Do not immediately restore an appliance adjusted in the same evaluation. |
| **B3: Comfort protection** | Indoor temperature is strictly greater than the comfort threshold. | Protect every appliance configured as `reduce` (initially only the Air Conditioner). Restore reduced appliances to normal power; adjust other eligible appliances if possible. An unresolved overload may remain if no other adjustment is possible. |
| **B4: User priority** | A user requests or cancels appliance priority. | Accept priority only if the minimum required household demand remains feasible. Reject infeasible requests and record the decision. On a temperature or limit change, revoke the newest eligible running priority first if ordinary load adjustment cannot resolve the overload. Cancelling priority removes protection and reevaluates the home. |
| **B5: Fault isolation and repair** | Reported appliance usage exceeds **150% of its rated power**. | Set the appliance to `faulted`, clear its power-on request and any priority, and set consumption to 0 W. Log B4 `priority-revoke` if applicable and B5 `fault`. Repair changes the state to `off`; the user must manually turn the appliance on again and reapply for priority if desired. |

### B4 capacity calculation

Count each non-faulted appliance once. Count the candidate and all existing priorities at rated power, even if switched off. For other appliances requested on, count non-adjustable loads at rated power, reducible loads at reduced power (rated power under comfort protection), and delayable loads at zero. Ignore other off appliances. Accept if the sum is at most the limit. Otherwise return HTTP 409 `INSUFFICIENT_POWER` with `details.shortfall` in watts and record `priority-reject`. The rejection leaves appliance states unchanged.

Granting priority to an off appliance does not start it. A delayed or reduced appliance with an active request resumes normal operation on acceptance. Ordinary switch-off keeps priority. When that appliance is switched back on, the system rechecks capacity. If its reservation is no longer feasible, the system records `priority-revoke` for that appliance and evaluates its request without priority. B1 still rejects new starts during an existing unresolved overload. A fault clears priority permanently until a fresh application succeeds.

### Constraints and boundary conditions

- Rated power must be a positive integer. Reduced power must be positive and lower than rated power.
- Room names must be nonempty and unique. A room containing appliances cannot be deleted.
- Only appliances configured for delay or reduction are eligible for automatic adjustment.
- Faulted appliances cannot be switched on before repair.
- At exactly 28°C, comfort protection is inactive; it activates only above the threshold.
- At exactly 150% of rated power, fault isolation is not triggered; reported usage must be greater than 150%.
- Invalid requests return API errors instead of silently bypassing constraints.

## 4. Testing Guide

### Before each scenario

1. Follow **5. How to Run**. Use a desktop browser wider than 900 px to see the appliance list. The map remains clickable on smaller screens.
2. Reset before each independent scenario. **T2 continues T1 without resetting.** Click **「測試介面」 → 「重置家園」** and confirm. This deletes created rooms, appliances and prior decisions. Verify 26°C, 5,000 W, 1,600 W actual, and an empty log. Close the panel with ✕.
3. In the corridor, the top-right list shows all appliances. Click an item or an appliance on the map and wait for its card to open automatically. **Pressing E again closes the card.** If walking manually with WASD or arrow keys, press E when nearby. Inside a room, the list only shows that room. Walk back to the corridor or reload the page to return to the entrance without resetting the database.
4. Use **「開啟」** and **「關閉」** for power, **「設為優先」** and **「取消優先」** for priority. To change temperature or the limit, enter the value in **「測試介面」** and click the corresponding **「套用」**. Check the HUD after each change.
5. Report power from the appliance card under **「測試：模擬用電／修復」**. Enter watts, click **「送出」** and check the result before clicking **「修復」**. A reading at or below 150% does not replace normal consumption.
6. Reopen **「決策紀錄」** after each operation to see the latest entries, especially after a rejection. B1–B5 appear as 超標調整, 自動恢復, 舒適保護, 使用者優先 and 故障處理. For exact codes use `GET /api/decisions?limit=50`. Ordinary configuration changes and T6 need no new decision.

### Reproducible test scenarios

| Test | Initial condition | Actions | Expected result |
|---|---|---|---|
| **T1: B1 overload** | Reset; limit 5,000 W; total 1,600 W. | Turn on Oven, then Water Heater. | Requested demand reaches 6,600 W. Oven changes to `delayed` (0 W). Actual total becomes **4,600 W**. A B1 decision is recorded. |
| **T2: B2 restoration** | Complete T1; Oven is delayed. | Turn off Water Heater. | Oven returns to `on`. Total becomes **3,600 W**, below the 4,800 W restoration threshold. A B2 decision is recorded. |
| **T3: B3 comfort protection** | Reset; temperature 26°C. | Set power limit to 1,000 W in the simulation interface, then set temperature to 29°C. | Air Conditioner is initially reduced to 800 W, then restored to 1,300 W by comfort protection. Total becomes **1,600 W**, with an unresolved overload of **600 W**. A B3 decision is recorded. |
| **T4: B4 priority** | Reset. | Turn on Oven, enable its priority, then turn on Water Heater. | Oven remains `on` at 2,000 W. Water Heater is delayed. Total is **3,600 W**. Priority acceptance is recorded under B4. |
| **T5: B5 fault and repair** | Reset; Refrigerator rated at 200 W. | Open Refrigerator's **「測試」** section. Report 301 W, verify the fault and disabled power button, then select **「修復」**. | Refrigerator becomes `faulted` at 0 W and records B5. After repair it becomes `off` and can be turned on manually. |
| **T6: Fault boundary** | Reset; Refrigerator rated at 200 W. | Report usage of exactly 300 W in its **「測試」** section. | No fault occurs because the reported usage does not exceed 150% of rated power. |
| **T7: Unresolved overload** | Reset. | Set power limit to 1,000 W; attempt to turn on Oven. | Air Conditioner reduces to 800 W. Initial total becomes **1,100 W**, so an unresolved-overload warning appears. The additional power-on request is rejected. |
| **T8: Room and appliance management** | Reset. | Open **「管理」**. Create a room named `Study`, select Study in 新增電器, add `Study Lamp` at 100 W with 不可調整, try deleting Study, then open the lamp and turn it on. | The room and appliance appear in status data and the map. The appliance starts `off`. Switching it on yields 1,700 W. Deleting an occupied room is rejected. Reset removes both. |

### Priority and reset regression scenarios

Each row starts from a new reset. Appliance names on screen include 烤箱 (Oven), 熱水器 (Water Heater), 洗衣機 (Washing Machine) and 冷氣 (Air Conditioner).

| Test | Initial condition | Actions | Expected result |
|---|---|---|---|
| **T9: Reject** | Reset at 5,000 W. | Turn on Water Heater and grant it priority. Request priority for Oven while it is off. | Minimum demand is 6,100 W. Reject with a 1,100 W shortage, keep Water Heater prioritized and record B4 priority-reject. |
| **T10: Exact capacity** | Reset. Set limit to 6,099 W. | Start and prioritize Water Heater. Request Oven priority. Raise the limit to 6,100 W, retry priority and start Oven. | First rejection is short by 1 W. At equality both priorities are accepted, AC reduces to 800 W, total 6,100 W. |
| **T11: Revoke newest** | Reset. | Start and prioritize Water Heater. Start and prioritize Washing Machine. Set temperature to 28°C, then 29°C. | At 28°C both priorities remain and AC is reduced. At 29°C AC returns to 1,300 W, Washing Machine loses priority and is delayed. Water Heater stays prioritized. Total 4,600 W. |
| **T12: Fault and repair** | Reset. Start and prioritize Water Heater. | Report 4,500 W, then 4,501 W. Prioritize Oven. Repair Water Heater. Start Oven and then Water Heater. Request Water Heater priority again. | 4,500 W preserves priority. 4,501 W triggers B4 revocation and B5 isolation. Repair returns Water Heater to off without priority. On restart it is delayed, total 3,600 W. New priority request is short by 1,100 W. |
| **T13: Dormant priority** | Reset. Leave Water Heater off. | Grant it priority. Set limit to 2,000 W and switch it on. | Its old priority is revoked before ordinary load adjustment. Water Heater is delayed. Total stays at 1,600 W without reapplying the limit. |
| **T14: Cancel** | Reset. | Start Oven, grant then cancel its priority. Start Water Heater. | B4 priority-cancel is recorded. Oven is delayed and total is 4,600 W. |
| **T15: Reset while moving** | Set 29°C and 1,000 W. | Start walking to Oven via the list. Immediately reset from the simulation drawer and confirm. | Movement stops at the entrance, no old card opens, both inputs show 26°C and 5,000 W, total is 1,600 W, and the decision list is empty. |

### Additional verification

- Current system data: `GET /api/status`
- Decision records: `GET /api/decisions?limit=50`
- Reset to the initial configuration: `POST /api/simulation/reset`
- Swagger API reference: http://localhost:3000/api/docs
- Run the automated backend tests as described below. They use isolated test databases.

## 5. How to Run

### Requirements

- Docker Desktop with Docker Compose.
- An internet connection for the initial image and dependency downloads.
- A modern browser such as Chrome, Edge, or Firefox.
- Port `3000` available on the host computer.

### Start the application

1. Extract the ZIP file.
2. Open a terminal in the extracted project directory containing `docker-compose.yml`.
3. Run:

   ```bash
   docker compose config --quiet
   docker compose up --build -d
   docker compose ps
   ```

4. Wait for **http://localhost:3000/api/health** to return `{"status":"ok"}`. Open **http://localhost:3000/api/status** and check the seeded data on a fresh volume. Open **http://localhost:3000**. The default page redirects to **http://localhost:3000/pixel/**.
5. Click **「測試介面」** for test scenarios, **「決策紀錄」** for automated decisions, or **「管理」** to configure rooms and appliances.

For a basic service check, open **http://localhost:3000/api/health** and expect `{"status":"ok"}`. Swagger documentation is available at **http://localhost:3000/api/docs**.

### Automated tests with Docker

From the project root, with the app running, execute the following commands. The container already includes the test dependencies.

```bash
docker compose exec -T app npm test
docker compose exec -T app npm run test:e2e
```

### Alternative local run without Docker

Use Node.js 22.24.0 with npm. Keep `frontend/` next to `backend/`. Start in the extracted project root with port 3000 free. No environment file is required.

```bash
cd backend
npm ci --ignore-scripts
npm run build
npm test
npm run test:e2e
node dist/main.js
```

Open the same application and testing URLs. The default local database is `backend/data/shpms.db`. Press Ctrl+C to stop the local process. Do not run both modes on the same port.

### Stop and troubleshoot

Stop the application without deleting stored data:

```bash
docker compose down
```

Inspect application logs:

```bash
docker compose logs -f app
```

Rebuild after changing source files:

```bash
docker compose up --build -d
```

SQLite data is initialized automatically on first startup and stored in the persistent Docker volume `app-data`. The **「重置家園」** control restores the initial six rooms, six appliances and settings, and clears decision history. Reset is destructive. Do not delete the Docker volume unless you intend to remove all stored data.

If port `3000` is unavailable, change the host port in `docker-compose.yml`, for example from `3000:3000` to `3001:3000`, and use port 3001 for every browser URL above.

### Source locations

- `frontend/index.html`: Default-page redirect.
- `frontend/pixel/index.html`: Pixel Home interface.
- `frontend/pixel/pixel.css`: Interface styles.
- `frontend/pixel/pixel.js`: Map rendering, movement, and API interactions.
- `backend/src/`: NestJS controllers, services, rules, and SQLite initialization.
- `backend/test/`: Backend integration tests.
- `Dockerfile` and `docker-compose.yml`: Application build, startup, and database persistence.

### Submission

Submit the complete project as **one ZIP file** by **December 21**. Each team submits **one copy**, uploaded by the **team leader**. The ZIP must include all source code, configuration, dependency information, the simulation interface, and this `README.md`.
