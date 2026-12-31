const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const mod = {exports:{}};
const code = ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/utils/pwaUpdateStatus.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
new Function('exports','module',code)(mod.exports,mod);
const {checkPwaUpdate}=mod.exports;
const worker={state:'activated'};
function fixture(change=()=>{}) {
  const reg=new EventTarget();
  Object.assign(reg,{active:worker,waiting:null,installing:null,update:async()=>change(reg,container)});
  const container={controller:worker,getRegistration:async()=>reg};
  return {reg,container};
}
(async()=>{
  assert.equal(await checkPwaUpdate({getRegistration:async()=>{throw Error('must not fetch offline')}},false),'offline');
  assert.equal(await checkPwaUpdate({getRegistration:async()=>undefined},true),'unavailable');
  assert.equal(await checkPwaUpdate(fixture().container,true),'none');
  assert.equal(await checkPwaUpdate(fixture(reg=>{reg.installing={state:'installing'}}).container,true),'pending');
  assert.equal(await checkPwaUpdate(fixture(reg=>{reg.waiting={state:'installed'}}).container,true),'pending');
  assert.equal(await checkPwaUpdate(fixture((reg,c)=>{reg.active=c.controller={state:'activated'}}).container,true),'pending');
  assert.equal(await checkPwaUpdate(fixture(reg=>reg.dispatchEvent(new Event('updatefound'))).container,true),'pending');
  const {reg,container}=fixture();reg.waiting={state:'installed'};assert.equal(await checkPwaUpdate(container,true),'pending');
  const stale=fixture();stale.container.controller={state:'activated'};assert.equal(await checkPwaUpdate(stale.container,true),'pending');
  await assert.rejects(checkPwaUpdate(fixture(()=>{throw Error('network')}).container,true),/network/);
  const settings=fs.readFileSync(path.resolve(__dirname,'../src/components/common/SettingsMenu.tsx'),'utf8').split('{/* Verifica Aggiornamenti PWA */}')[1].split('{/* Versione Build Tecnica */}')[0];
  assert.match(settings,/checkPwaUpdate/);assert.doesNotMatch(settings,/location\.reload|SKIP_WAITING/);
  const info=fs.readFileSync(path.resolve(__dirname,'../src/components/common/AppInfo.tsx'),'utf8');
  assert.match(info,/installedPwa \? \(/);assert.match(info,/checkPwaUpdate/);assert.match(info,/requestAppUpdateApply/);
  assert.doesNotMatch(info,/location\.reload|SKIP_WAITING|caches\.delete|indexedDB\.deleteDatabase/);
  const toast=fs.readFileSync(path.resolve(__dirname,'../src/components/common/UpdateToast.tsx'),'utf8');
  assert.match(toast,/onNeedReload\(\) \{\}/);
  const app=fs.readFileSync(path.resolve(__dirname,'../src/App.tsx'),'utf8');
  assert.match(app,/addEventListener\(APP_APPLY_UPDATE_EVENT/);assert.match(app,/if \(liveIsOpen\(\) \|\| editorIsOpen\(\)\)/);
  console.log('PASS PWA update status: offline, unregistered, no update, installing/waiting, auto activation, errors, safe reload guard');
})().catch(err=>{console.error(err);process.exitCode=1;});
