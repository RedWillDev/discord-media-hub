export function readConfig(env = process.env) {
  function required(key) {
    const value = env[key]?.trim();
    if (!value) throw new Error('Variable manquante : ' + key);
    return value;
  }
  function url(key) {
    const value = new URL(required(key));
    if (!['http:', 'https:'].includes(value.protocol) || value.username || value.password || value.search || value.hash) throw new Error(key + ' invalide');
    return value.href.replace(/\/$/, '');
  }
  const cinema = env.ENABLE_CINEMA !== 'false';
  const bitrate = Number(env.JELLYFIN_MAX_BITRATE || 4000000);
  if (!Number.isFinite(bitrate) || bitrate < 500000 || bitrate > 20000000) throw new Error('JELLYFIN_MAX_BITRATE invalide');
  const music = env.ENABLE_MUSIC !== 'false';
  if (!cinema && !music) throw new Error('Active au moins un module');
  return {
    token: required('DISCORD_TOKEN'),
    clientId: required('DISCORD_CLIENT_ID'),
    guildId: required('DISCORD_GUILD_ID'),
    secret: cinema ? required('DISCORD_CLIENT_SECRET') : '',
    roleId: env.DISCORD_ALLOWED_ROLE_ID?.trim() || '',
    port: Number(env.PORT || 3000),
    cinema, music,
    jellyfin: cinema ? {url:url('JELLYFIN_URL'), username:required('JELLYFIN_USER'), password:required('JELLYFIN_PASSWORD'), maxBitrate:bitrate} : null,
    navidrome: music ? {url:url('NAVIDROME_URL'), apiKey:env.NAVIDROME_API_KEY?.trim(), username:env.NAVIDROME_USER?.trim(),password:env.NAVIDROME_PASSWORD} : null
  };
}
