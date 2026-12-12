function hostingConfig(env){
  const port=Number(env.PORT || 3000);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('PORT must be a valid TCP port.');
  const supplied=env.PUBLIC_ORIGIN || env.RENDER_EXTERNAL_URL;
  let publicOrigin=null;
  if(supplied){const url=new URL(supplied);if(url.protocol!=='https:')throw Error('Hosted access requires an HTTPS public origin.');publicOrigin=url.origin;}
  if(env.RENDER==='true'&&!publicOrigin)throw Error('RENDER_EXTERNAL_URL or PUBLIC_ORIGIN is required.');
  let staticOrigin=null;
  if(env.STATIC_ORIGIN){
    let url;
    try{url=new URL(env.STATIC_ORIGIN);}catch{throw Error('STATIC_ORIGIN must be a valid URL.');}
    if(!['http:','https:'].includes(url.protocol))throw Error('STATIC_ORIGIN must be an HTTP(S) origin.');
    if(env.RENDER==='true'&&url.protocol!=='https:')throw Error('STATIC_ORIGIN must use HTTPS in production.');
    staticOrigin=url.origin;
  }
  // Extra same-Wi-Fi origins for iPad previews (for example
  // ALLOWED_HOSTS="192.168.1.20:3000"). Accept a bare host:port or a full URL.
  const extraOrigins=String(env.ALLOWED_HOSTS||'').split(',').map(entry=>entry.trim()).filter(Boolean).map(entry=>{
    try{const url=new URL(/^[a-z]+:\/\//i.test(entry)?entry:'http://'+entry);return url.origin;}catch{throw Error('ALLOWED_HOSTS must be a host:port or URL.');}
  });
  const origins=new Set(['http://localhost:'+port,'http://127.0.0.1:'+port,...extraOrigins,...(publicOrigin?[publicOrigin]:[]),...(staticOrigin?[staticOrigin]:[])]);
  return {port,publicOrigin,staticOrigin,demoMode:env.DEMO_MODE==='true',allowedHosts:new Set([...origins].map(o=>new URL(o).host)),allowedOrigins:origins,databaseUrl:env.DATABASE_URL || null};
}
module.exports={hostingConfig};
