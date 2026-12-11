import { analyzeTriage } from "./triage-engine.js";

let assistantOffline = false;
let apiAvailable = true;

export function setAssistantOffline(offline) {
    assistantOffline = Boolean(offline);
}

export function isAssistantOffline() {
    return assistantOffline;
}

/**
 * Generate AI-assisted triage suggestion for a student/staff request.
 * Uses the local `/api/triage` endpoint when running under server.mjs,
 * and falls back cleanly to the client-side triage engine on static servers
 * (such as `python -m http.server 8000`).
 */
export async function suggestTriage({ id, subject, location, text, peers = [], attachments = [] }) {
    if (assistantOffline) {
        return null;
    }

    if (apiAvailable) {
        try {
            const response = await fetch("./api/triage", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    id,
                    subject,
                    location,
                    text,
                    peers,
                    attachments: attachments.map(a => ({ name: a.name, type: a.type, size: a.size })),
                }),
            });

            if (response.status === 503) {
                return null;
            }
            if (response.status === 404 || response.status === 405 || response.status === 501) {
                apiAvailable = false;
            } else if (response.ok) {
                return await response.json();
            }
        } catch {
            apiAvailable = false;
        }
    }

    return analyzeTriage({ id, subject, location, text, peers, attachments });
}
