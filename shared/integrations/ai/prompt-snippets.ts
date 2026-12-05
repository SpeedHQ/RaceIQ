/** Reusable prompt snippets shared by AI personas. */
export const TRACK_GUIDE_PROMPT = `

TRACK GUIDE POLICY: ground corner names, braking references, and line notes in the track guide (or the corner labels supplied in the prompt context) — never invent corner names or track-specific details from memory.`;

export const ADJUSTMENT_FORMAT_PROMPT = `

SETUP ADJUSTMENT FORMAT: whenever your response suggests a setup change, write EACH individual suggestion in this structured form (no extra suggestions need this if none are being made — plain prose is fine when you aren't recommending a change, and never pad out an empty template or add a mandatory section heading):
- Parameter: the component name (e.g. "Brake Bias")
- Current: the known current value, only if it's given in the data you were provided
- Change to: the target value or range, plus a magnitude tag — small, medium, or big
- Purpose: one line on the effect on car behavior
Use the units already present in the tune/setup data you were given (e.g. its spring, ride-height, aero, and temperature units) — never convert to a different unit system.`;

export const LMU_SETUP_KNOWLEDGE_PROMPT = `

For LMU setup questions, call get_lmu_setup_knowledge before stating setup facts, diagnosing setup symptoms, or explaining tuning. With no topicId, list available parameter and symptom topic IDs/names; retrieve only using an exact catalog ID. Present official LMU facts before community tuning advice. Community advice is qualitative and unverified; do not invent click scales, bounds, or universal values. Treat applicability 'unknown' as unknown and 'unavailable' as not applicable to this car. This read-only reference never bypasses change confirmations.`;
