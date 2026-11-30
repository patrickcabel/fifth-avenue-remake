const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {WriteQueue}=require('./write-queue.cjs');
const {withTransaction}=require('./database.cjs');
const COLUMNS='id, name, code, role, active, revision, salt, hash, created_at';
class StaffCodes{
  constructor(file,options={}){
    this.file=file;
    this.backend=options.backend||'json';
    this.pool=this.backend==='postgres'?(options.pool||require('./database.cjs').createPool(process.env.DATABASE_URL)):null;
    this.users=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).users:[];
    this.writes=new WriteQueue('Staff accounts');
    this.readyPromise=null;
  }
  ready(){
    if(this.backend!=='postgres')return Promise.resolve(this);
    if(!this.readyPromise){
      this.readyPromise=(async()=>{
        try{
          const {rows}=await this.pool.query('SELECT '+COLUMNS+' FROM fifth_staff_users ORDER BY code ASC');
          if(rows.length)this.users=rows.map(row=>({id:row.id,name:row.name,code:row.code,role:row.role,active:row.active,revision:row.revision,salt:row.salt,hash:row.hash,createdAt:row.created_at===null?undefined:Number(row.created_at)}));
          else if(this.users.length)await this.persist(this.users);
        }catch(error){console.error('Staff accounts load failed: '+error.message);this.readyPromise=null;}
        return this;
      })();
    }
    return this.readyPromise;
  }
  list(){return this.users.map(({id,name,code,role,active})=>({id,name,code,role,active}));}
  save(users){
    this.users=users;
    if(this.backend==='postgres'){const snapshot=structuredClone(users);this.writes.push(()=>this.persist(snapshot));return;}
    fs.mkdirSync(path.dirname(this.file),{recursive:true});fs.writeFileSync(this.file+'.tmp',JSON.stringify({version:1,users}),{mode:0o600});fs.renameSync(this.file+'.tmp',this.file);
  }
  async persist(users){
    await withTransaction(this.pool,async client=>{
      await client.query('DELETE FROM fifth_staff_users');
      if(!users.length)return;
      const values=[];const tuples=users.map(u=>{const base=values.length;values.push(u.id,u.name,u.code,u.role,u.active,u.revision,u.salt,u.hash,u.createdAt??null);return '('+Array.from({length:9},(_,i)=>'$'+(base+1+i)).join(', ')+')';});
      await client.query('INSERT INTO fifth_staff_users ('+COLUMNS+') VALUES '+tuples.join(', '),values);
    });
  }
  flush(){return this.backend==='postgres'?this.writes.flush():Promise.resolve();}
  validateCode(code){if(typeof code!=='string'||!/^\d{4}$/.test(code))throw Error('Employee code must contain exactly four digits.');}
  validatePin(pin){if(typeof pin!=='string'||!/^\d{3}$/.test(pin))throw Error('PIN must contain exactly three digits.');}
  create(input){
    this.validateCode(input.code);this.validatePin(input.pin);
    if(typeof input.name!=='string'||!input.name.trim()||input.name.length>100)throw Error('Staff name is required.');
    if(!['staff','manager'].includes(input.role))throw Error('Choose a staff or manager role.');
    if(this.users.some(u=>u.code===input.code)){const e=Error('This employee code is already assigned.');e.status=409;throw e;}
    const salt=crypto.randomBytes(32).toString('hex');
    const user={id:crypto.randomUUID(),name:input.name.trim(),code:input.code,role:input.role,active:true,revision:1,salt,hash:crypto.scryptSync(input.pin,salt,64).toString('hex'),createdAt:Date.now()};
    this.save([...this.users,user]);return this.list().find(u=>u.id===user.id);
  }
  verify(code,pin){
    if(typeof code!=='string'||typeof pin!=='string'||!/^\d{4}$/.test(code)||!/^\d{3}$/.test(pin))return null;
    const user=this.users.find(u=>u.code===code);
    const hash=crypto.scryptSync(pin,user?.salt || 'invalid-staff-code',64);
    return user?.active&&crypto.timingSafeEqual(hash,Buffer.from(user.hash,'hex'))?user:null;
  }
  update(id,input,actor){
    const users=structuredClone(this.users),user=users.find(u=>u.id===id);
    if(!user){const e=Error('Staff member not found.');e.status=404;throw e;}
    if(input.action==='pin'){this.validatePin(input.pin);user.salt=crypto.randomBytes(32).toString('hex');user.hash=crypto.scryptSync(input.pin,user.salt,64).toString('hex');}
    else if(input.action==='active'&&typeof input.active==='boolean'){
      if(!input.active&&actor.employeeId===id)throw Error('You cannot deactivate your own account.');
      if(!input.active&&user.role==='manager'&&users.filter(u=>u.role==='manager'&&u.active&&u.id!==id).length===0)throw Error('Keep at least one employee-code manager active.');
      user.active=input.active;
    }else throw Error('Invalid staff account change.');
    user.revision++;this.save(users);return this.list().find(u=>u.id===id);
  }
}
module.exports={StaffCodes};
