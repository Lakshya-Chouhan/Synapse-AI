# Campus Helpdesk

A full-stack, zero-dependency **Student Services Helpdesk** web application built with vanilla JavaScript (ES Modules), HTML5, CSS3, and Node.js.

Students can report campus issues (hostels, labs, fees, exams, Wi-Fi, and safety emergencies) with file attachments and track live progress, while desk staff can review AI-assisted triage suggestions, refine routing and handoffs, monitor SLAs, and update report statuses.

---

## Key Features

- **Role-Based Workspaces (Student & Staff):**
  - **Students:** Submit new requests with up to 3 file attachments (max 500 KB each), view a dedicated **Profile & Report Status** dashboard, and read staff updates.
  - **Staff:** Access the full service desk, log walk-in/phone messages, manage **Saved Assignments**, monitor **Work Progress** across stages (`New` → `Assigned` → `In progress` → `Waiting on student` → `Resolved`), and filter by team queues.
  - **Account Creation:** Sign in with built-in demo accounts or create custom Student and Staff accounts with enforced role permissions.
- **AI-Assisted Triage & Hinglish Support:**
  - Automatically suggests **Category**, **Priority**, **Receiving Team**, **Next Action**, and **Handoff Instructions**.
  - Supports **Gemini 2.5 Flash** when `GEMINI_API_KEY` is configured, with an automatic fallback to a deterministic rules engine (`rules.js` & `triage-engine.js`).
  - Accurately handles **English and Hinglish** inputs (e.g., *"Neelkanth hostel kamra 402 me kal raat se bijli nahi aa rahi"*).
  - Detects true safety, medical, and imminent exam emergencies while avoiding false-positive *"urgent"* traps (such as *"not urgent"* or *"urgent care form"*).
  - **Duplicate & Cluster Detection:** Flags related reports for the same incident while enforcing room isolation so different rooms are not mixed up.
  - **Manual Fallback Mode:** Staff can toggle the AI assistant offline at any time to route requests manually.
- **SLA & Response Time Tracking:**
  - Tracks triage time, first-response time, and resolution time against priority-based SLA targets:
    - **High:** 15m triage / 30m reply
    - **Medium:** 2h triage / 4h reply
    - **Low:** 8h triage / 24h reply
- **Personalization & Accessibility:**
  - Gender-based workspace themes (*Male* → Blue, *Female* → Pink, *Prefer not to say* → Classic Evergreen) selected at sign-in/sign-up.
  - Built-in **High Contrast Text** toggle, keyboard-friendly navigation, and ARIA live regions.
- **Full-Stack Persistence with Static Fallback:**
  - Persists accounts, requests, reviews, status history, and updates to `data/db.json` via `server.mjs`, pre-seeded with 40 realistic campus messages from `messages.json`.
  - Gracefully falls back to `localStorage` and client-side triage if served on a static HTTP server.

---

## Project Structure

```text
.
├── index.html          # Main application shell, auth tabs, workspace, and intake modal
├── desk.css            # Responsive layout, theme variables, status steppers, high-contrast mode
├── desk.js             # UI state management, event handlers, attachment handling, and routing
├── view.js             # DOM rendering for lists, tickets, metrics bar, and role panels
├── store.js            # Data store, SLA/metrics calculations, and backend/localStorage sync
├── ai.js               # Client-side AI triage wrapper with /api/triage and offline toggle
├── rules.js            # Keyword taxonomy, Hinglish patterns, and priority/category rules
├── triage-engine.js    # Deterministic triage analyzer, handoff generator, and cluster detection
├── server.mjs          # Zero-dependency Node.js HTTP server, REST API, and Gemini integration
├── messages.json       # 40 seed campus helpdesk messages (English & Hinglish)
├── data/
│   └── db.json         # Persistent JSON database (auto-created/updated by server.mjs)
└── tests/
    └── triage.test.mjs # End-to-end and unit test suite using node:test
```

---

## Getting Started

### Prerequisites

- **Node.js 18+** (uses built-in `fetch`, `node:test`, and ES Modules—no `npm install` required).

### Run the Application

1. Start the local server:
   ```bash
   node server.mjs
   ```
2. Open your browser and navigate to:
   ```text
   http://127.0.0.1:3000
   ```

### Optional: Enable Gemini AI Triage

To use Google's `gemini-2.5-flash` model for `/api/triage` (with automatic fallback to the local rules engine if unavailable):

```bash
export GEMINI_API_KEY="your-api-key-here"
node server.mjs
```

On Windows (PowerShell):
```powershell
$env:GEMINI_API_KEY="your-api-key-here"
node server.mjs
```

You can also customize the port with `PORT=8080 node server.mjs`.

---

## Demo Accounts

The workspace includes three built-in accounts to test both roles immediately:

| Name | Role | Access |
| :--- | :--- | :--- |
| **Meghna Rao** | Staff | Full service desk, AI triage, routing, work progress, and SLA metrics |
| **Aman Verma** | Student | Submit requests, view personal ticket history, and track report status |
| **Sara Khan** | Student | Submit requests, view personal ticket history, and track report status |

You can also create new **Student** or **Staff** accounts directly from the **Create account** tab on the sign-in screen.

---

## API Endpoints

When running `server.mjs`, the following REST endpoints are available:

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Returns server status, active triage mode (`gemini+rules` or `smart-rules`), and backend type. |
| `GET` | `/api/accounts` | Lists built-in and custom accounts. |
| `POST` | `/api/accounts` | Creates a new Student or Staff account. |
| `GET` | `/api/requests` | Returns all merged seed and submitted requests with their review state. |
| `POST` | `/api/requests` | Submits a new request (supports up to 3 base64 attachments). |
| `PATCH` | `/api/requests/:id/review` | *(Staff only)* Updates triage classification, team assignment, handoff, and status history. |
| `POST` | `/api/requests/:id/updates` | *(Staff only)* Sends a status update/reply (with optional attachments) to the student. |
| `POST` | `/api/triage` | Generates a triage suggestion using Gemini (if configured) or the local triage engine. |

---

## Running Tests

The project uses Node's built-in test runner (`node:test`) to verify triage accuracy, Hinglish handling, room isolation, SLA calculations, role permissions, and full-stack HTTP persistence.

Run the test suite with:

```bash
node --test
```