/**
 * Constants shared between the MoTeC importer (server) and anything that has
 * to tell an imported session apart from a recorded one (client).
 */

/**
 * `sessions.source` value written by the MoTeC importer.
 *
 * A session carrying this marker was transcoded from a `.ld` export: its
 * racing line is dead-reckoned from speed/yaw rather than logged, and it has
 * no absolute world position. Anything that compares position or renders a
 * track map must treat it as approximate — hence the UI keeps imported
 * sessions in their own list rather than mixing them with recorded ones.
 */
export const MOTEC_SESSION_SOURCE = "motec";
