(() => {
  const button=document.querySelector('#staff-logout');
  button?.addEventListener('click',async()=>{
    button.disabled=true;
    try{
      const response=await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw Error('Could not sign out. Please try again.');
      location.replace('/login.html');
    }catch(e){const notice=document.querySelector('#notice');if(notice)notice.textContent=e.message;button.disabled=false;}
  });
  async function check(){
    try{
      const r=await fetch('/api/auth/status',{signal:AbortSignal.timeout(8000)});
      if(!r.ok)return;
      const state=await r.json();
      const banner=document.querySelector('.demo-banner span');
      if(state.demoMode&&banner)banner.textContent='Hosted demo · Use fictional customer details. Records may reset on restart.';
      if(!state.authenticated){location.replace('/login.html');return;}
      document.querySelectorAll('#staff-accounts-button,#team-nav').forEach(element=>{element.hidden=state.role!=='manager';});
      const backup=document.querySelector('#backup-button');
      if(backup)backup.hidden=state.databaseBackend==='postgres';
      const identity=document.querySelector('#staff-identity');
      if(identity)identity.textContent=state.username+(state.code?' · '+state.code:'');
    }
    catch{/* The dashboard shows its disconnected state if the backend is offline. */}
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)check();});
  setInterval(check,60000);
  check();
})();
