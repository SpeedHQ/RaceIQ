/** Routes that read an installed game or the screen: the dev proxy vouches for them and the server answers them only on this PC. */
export const LOCAL_ONLY_PATH = /^\/api\/(?:replay\/(?:[a-z0-9]+-scene|game-installs)|live\/screen-standings)\//;
