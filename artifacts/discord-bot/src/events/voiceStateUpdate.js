import { Events } from "discord.js";
import { activityTracker } from "../utils/activityTracker.js";

export const name = Events.VoiceStateUpdate;

// Voice time for Member of the Month. Never let a tracking problem affect anything else.
export function execute(oldState, newState) {
  try {
    activityTracker.onVoiceStateUpdate(oldState, newState);
  } catch (err) {
    console.error("❌ Voice activity tracking failed:", err?.message || err);
  }
}
