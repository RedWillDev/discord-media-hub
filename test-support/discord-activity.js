export const instanceId='i-test-gc-guild1-123456789012345678';
export const activityFetcher=(config,channel,fetcher,users=['host','guest','user1','listener'])=>async(url,options)=>{
  if(String(url).includes('/activity-instances/')){
    const id=decodeURIComponent(String(url).split('/').at(-1));
    return Response.json({application_id:config.clientId,instance_id:id,launch_id:'1',location:{kind:'gc',guild_id:config.guildId,channel_id:channel},users});
  }
  return fetcher(url,options);
};
