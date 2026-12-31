interface F1Team {
  id: number;
  name: string;
  fullName: string;
  chassis: string;
  image: string;
}

export const f1Teams: F1Team[] = [
  { id: 8, name: "McLaren", fullName: "McLaren Formula 1 Team", chassis: "MCL39", image: "/game-images/f1-2025/cars/mclaren.png" },
  { id: 1, name: "Ferrari", fullName: "Scuderia Ferrari HP", chassis: "SF-25", image: "/game-images/f1-2025/cars/ferrari.png" },
  { id: 2, name: "Red Bull Racing", fullName: "Oracle Red Bull Racing", chassis: "RB21", image: "/game-images/f1-2025/cars/redbullracing.png" },
  { id: 0, name: "Mercedes", fullName: "Mercedes-AMG Petronas F1 Team", chassis: "W16", image: "/game-images/f1-2025/cars/mercedes.png" },
  { id: 4, name: "Aston Martin", fullName: "Aston Martin Aramco F1 Team", chassis: "AMR25", image: "/game-images/f1-2025/cars/astonmartin.png" },
  { id: 5, name: "Alpine", fullName: "BWT Alpine F1 Team", chassis: "A525", image: "/game-images/f1-2025/cars/alpine.png" },
  { id: 7, name: "Haas", fullName: "MoneyGram Haas F1 Team", chassis: "VF-25", image: "/game-images/f1-2025/cars/haas.png" },
  { id: 6, name: "Racing Bulls", fullName: "Visa Cash App Racing Bulls", chassis: "VCARB 02", image: "/game-images/f1-2025/cars/racingbulls.png" },
  { id: 3, name: "Williams", fullName: "Williams Racing", chassis: "FW47", image: "/game-images/f1-2025/cars/williams.png" },
  { id: 9, name: "Sauber", fullName: "Stake F1 Team Kick Sauber", chassis: "C45", image: "/game-images/f1-2025/cars/sauber.png" },
];

/** F1 World and MyTeam have the driver's own livery, so no photo of them exists. */
const OWN_LIVERY_IDS = new Set(["41", "42"]);
export const F1_STAND_IN_IMAGE = "/game-images/f1-2025/cars/mclaren.png";

export function f1CarImage(carId: string | null | undefined): string | undefined {
  return f1Teams.find((team) => String(team.id) === carId)?.image ?? (carId && OWN_LIVERY_IDS.has(carId) ? F1_STAND_IN_IMAGE : undefined);
}
