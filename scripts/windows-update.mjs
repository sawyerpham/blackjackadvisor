import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const executable = 'blackjack-advisor.exe';
const resources = ['bridge',executable,'uninstall.exe','auto-stop.exe','compare.exe'];

async function move(source,to) {
  for (let i=0;;i++) {
    try { fs.renameSync(source,to); return; }
    catch (error) {
      if (i>=40 || !['EPERM','EACCES','EBUSY'].includes(error.code)) throw error;
      await delay(500);
    }
  }
}

/** Preserve the installed program files and restore them if the NSIS update or practice launch fails. */
export async function replace(destination, staging, install, verify) {
  if (!fs.existsSync(path.join(destination,executable))) throw new Error('Missing existing application.');
  const backup = path.join(staging,'previous');
  fs.mkdirSync(backup);
  for (const name of resources) {
    const source = path.join(destination,name);
    if (fs.existsSync(source)) fs.cpSync(source,path.join(backup,name),{recursive:true,verbatimSymlinks:true});
  }
  try {
    await install();
    await verify();
  } catch (error) {
    fs.mkdirSync(destination,{recursive:true});
    for (const name of resources) {
      const live = path.join(destination,name), saved = path.join(backup,name);
      if (fs.existsSync(live)) await move(live,path.join(staging,'failed-'+name));
      if (fs.existsSync(saved)) await move(saved,live);
    }
    throw error;
  }
  fs.rmSync(backup,{recursive:true,force:true,maxRetries:10});
}

async function run() {
  const [destination,local,pid,length] = process.argv.slice(2);
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const installer = path.join(dir,'update.exe');
  const stream = fs.createWriteStream(installer,{flags:'wx'});
  const { pipeline } = await import('node:stream/promises');
  await pipeline(process.stdin,stream);
  if (stream.bytesWritten !== Number(length)) throw new Error('Incomplete update.');
  for (let i=0;;i++) {
    try { process.kill(Number(pid),0); }
    catch (error) { if (error.code==='ESRCH') break; throw error; }
    if (i===300) throw new Error('App has not exited.');
    await delay(100);
  }
  const live = path.join(destination,executable);
  const staging = fs.mkdtempSync(path.join(path.dirname(destination),'.advisor-recovery-'));
  try {
    await replace(destination, staging,
      () => execFileSync(installer,['/P','/UPDATE','/D='+destination],{windowsHide:true,windowsVerbatimArguments:true}),
      () => execFileSync(live,['--self-test'],{windowsHide:true,timeout:180000,env:{...process.env,BJ_TEST_RUNTIME:local}}));
    fs.rmSync(staging,{recursive:true,force:true,maxRetries:10});
  } catch (error) {
    fs.writeFileSync(path.join(dir,'failed'),'Update failed. Check the installed application.');
    throw error;
  } finally {
    fs.rmSync(installer,{force:true,maxRetries:10});
    fs.writeFileSync(path.join(dir,'finished'),'');
  }
}

if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run();
