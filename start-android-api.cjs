const path = require('node:path');
const {spawn} = require('node:child_process');
const root = __dirname;
const cache=path.resolve(root,'../AAROGYA_DRISHTI/.git');
process.chdir(root);
if (process.argv[2] === 'api') {
  // Only the local API process needs the binding restricted to loopback.
  const http = require('node:http');
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function(port, ...args) {
    return listen.call(this, Number(port), '127.0.0.1', ...args);
  };
  process.chdir('server');

  import('./server/src/server.ts');
} else {
  const {MongoMemoryReplSet} = require('mongodb-memory-server');
  let db, stopping=false;
  const children=[];
  const stop=async(code=0)=>{
    if(stopping) return;
    stopping=true;
    for(const proc of children) if(proc.exitCode===null) proc.kill();
    if(db) await db.stop();
    process.exit(code);
  };
  process.on('SIGINT',()=>stop());
  process.on('SIGTERM',()=>stop());
  function launch(command,args,cwd,env){
    const proc=spawn(command,args,{cwd,env,stdio:'inherit'});
    children.push(proc);
    proc.on('error',e=>{ console.error(e.message); stop(1); });
    proc.on('exit',code=>{ if(!stopping) { console.error('Service stopped',args[0],code); stop(1); } });
  }
  (async()=>{
    const env={};
    for(const name of ['PATH','SystemRoot','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','COMSPEC','PATHEXT','ProgramFiles','SystemDrive','WINDIR']) if(process.env[name]) env[name]=process.env[name];
    const cfg={JWT_SECRET:require('node:crypto').randomBytes(48).toString('hex')};
    const port = process.env.DRISHTI_PARALLEL_DEMO === '1' ? 5088 : 5087;
    const aiPort = port + 3000;
    db=await MongoMemoryReplSet.create({binary:{systemBinary:path.resolve(cache,'mongo-bin/mongod-x64-win32-7.0.24.exe')},replSet:{count:1,name:'rsLocal',ip:'127.0.0.1'},instanceOpts:[{port:port+22100}]});
    const uri=db.getUri('aarogya_local');
    launch(process.execPath,['--import','tsx',__filename,'api'],root,{...env,PORT:String(port),NODE_ENV:'development',LOG_LEVEL:'error',MONGO_URI:uri,MONGODB_URI:uri,SIMULATION_MODE:'true',JWT_SECRET:cfg.JWT_SECRET,CLIENT_ORIGIN:'http://127.0.0.1:5087',AI_SERVICE_URL:'http://127.0.0.1:'+aiPort});
    launch(path.resolve(cache,'ai-venv/Scripts/python.exe'),['-B','-m','uvicorn','ai_service.main:app','--host','127.0.0.1','--port',String(aiPort)],root,{...env,PYTHONUTF8:'1',TORCH_FORCE_WEIGHTS_ONLY_LOAD:'1',HF_HUB_OFFLINE:'1'});
  })().catch(error=>{console.error(error.message);stop(1)});
}

