// Shared by the track page's setups and ranges and by the setups list, so the groups stay identical.

export const SETUP_GROUPS: { title: string; fields: [string, string, string?][] }[] = [
  {
    title: "Aero",
    fields: [
      ["frontWing", "Front Wing"],
      ["rearWing", "Rear Wing"],
    ],
  },
  {
    title: "Transmission",
    fields: [
      ["diffOnThrottle", "On Throttle", "%"],
      ["diffOffThrottle", "Off Throttle", "%"],
    ],
  },
  {
    title: "Geometry",
    fields: [
      ["frontCamber", "F Camber", "°"],
      ["rearCamber", "R Camber", "°"],
      ["frontToe", "F Toe", "°"],
      ["rearToe", "R Toe", "°"],
    ],
  },
  {
    title: "Suspension",
    fields: [
      ["frontSuspension", "F Susp"],
      ["rearSuspension", "R Susp"],
      ["frontAntiRollBar", "F ARB"],
      ["rearAntiRollBar", "R ARB"],
      ["frontRideHeight", "F Height"],
      ["rearRideHeight", "R Height"],
    ],
  },
  {
    title: "Brakes",
    fields: [
      ["brakePressure", "Pressure"],
      ["frontBrakeBias", "Bias"],
    ],
  },
  {
    title: "Tires",
    fields: [
      ["frontLeftTyrePressure", "FL", " psi"],
      ["frontRightTyrePressure", "FR", " psi"],
      ["rearLeftTyrePressure", "RL", " psi"],
      ["rearRightTyrePressure", "RR", " psi"],
    ],
  },
];
