/** Routes that read an installed game: the dev proxy vouches for them and the server answers them only on this PC. */
export const LOCAL_SCENE_PATH = /^\/api\/replay\/(?:[a-z0-9]+-scene|game-installs)\//;
