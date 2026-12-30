/** The web app's built-in copy; it is replaced by `GET /api/game-data` before pages show it. */
import cars from "../assets/data/cars.json" with { type: "json" };
import tracks from "../assets/data/tracks.json" with { type: "json" };
import signatures from "../assets/data/track-signatures.json" with { type: "json" };

export { cars, tracks, signatures };
