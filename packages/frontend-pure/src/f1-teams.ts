interface F1Team {
  id: number;
  name: string;
  fullName: string;
  chassis: string;
  image: string;
}

export const f1Teams: F1Team[] = [
  { id: 8, name: "McLaren", fullName: "McLaren Formula 1 Team", chassis: "MCL39", image: "/car-images/f1/mclaren.png" },
  { id: 1, name: "Ferrari", fullName: "Scuderia Ferrari HP", chassis: "SF-25", image: "/car-images/f1/ferrari.png" },
  { id: 2, name: "Red Bull Racing", fullName: "Oracle Red Bull Racing", chassis: "RB21", image: "/car-images/f1/redbullracing.png" },
  { id: 0, name: "Mercedes", fullName: "Mercedes-AMG Petronas F1 Team", chassis: "W16", image: "/car-images/f1/mercedes.png" },
  { id: 4, name: "Aston Martin", fullName: "Aston Martin Aramco F1 Team", chassis: "AMR25", image: "/car-images/f1/astonmartin.png" },
  { id: 5, name: "Alpine", fullName: "BWT Alpine F1 Team", chassis: "A525", image: "/car-images/f1/alpine.png" },
  { id: 7, name: "Haas", fullName: "MoneyGram Haas F1 Team", chassis: "VF-25", image: "/car-images/f1/haas.png" },
  { id: 6, name: "Racing Bulls", fullName: "Visa Cash App Racing Bulls", chassis: "VCARB 02", image: "/car-images/f1/racingbulls.png" },
  { id: 3, name: "Williams", fullName: "Williams Racing", chassis: "FW47", image: "/car-images/f1/williams.png" },
  { id: 9, name: "Sauber", fullName: "Stake F1 Team Kick Sauber", chassis: "C45", image: "/car-images/f1/sauber.png" },
];
