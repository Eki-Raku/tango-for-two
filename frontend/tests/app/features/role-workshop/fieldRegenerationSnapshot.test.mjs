import test from "node:test";
import assert from "node:assert/strict";
import { createFreshDraft, saveDraft, loadDraft } from "../../../../app/features/role-workshop/draftStore.ts";
import { captureFieldRegeneration, matchesFieldRegeneration, canApplyFieldRegeneration } from "../../../../app/features/role-workshop/fieldRegenerationSnapshot.ts";
import { recoverWorkshopDraft } from "../../../../app/features/role-workshop/taskRecovery.ts";
import { startProfile } from "../../../../app/features/role-workshop/taskPolling.ts";

function draft() {
  const value=createFreshDraft();value.name="角色";value.sourceWork="作品";
  value.step2.selections.background={value:"用户改正的背景",summary:"背景"};
  value.step2.selections.world_setting={value:"原世界",summary:"世界"};
  return value;
}
test("request captures current text and async wrapper forwards its exact snapshot",async()=>{
  const d=draft(),snapshot=captureFieldRegeneration(d,"world_setting");let sent;
  const args={name:d.name,sourceWork:d.sourceWork,immersion:d.immersion,regenerateField:"world_setting",regenerationContext:snapshot};
  await startProfile({startProfileTask:async(input)=>{sent=input;return{status:"ok",data:{task_id:"task"}};}},args,()=>{});
  assert.equal(sent.regenerationContext.background,"用户改正的背景");assert.equal(sent.regenerationContext.fieldValue,"原世界");
  assert.ok(matchesFieldRegeneration(d,"world_setting",snapshot));
  assert.ok(canApplyFieldRegeneration(d,"world_setting",snapshot,snapshot.revision));
});
for(const [name,mutate] of [
  ["background edit",d=>d.step2.selections.background.value="新背景"],
  ["target edit",d=>d.step2.selections.world_setting.value="新的手填世界"],
  ["new draft",d=>d.creationToken="different-draft"],
  ["new role",d=>d.name="另一角色"],
  ["new work",d=>d.sourceWork="另一作品"],
  ["new immersion",d=>d.immersion=!d.immersion],
])test(`${name} cannot be overwritten by old result`,()=>{const d=draft(),s=captureFieldRegeneration(d,"world_setting");mutate(d);assert.equal(canApplyFieldRegeneration(d,"world_setting",s,s.revision),false);});
test("retry revision and an old server missing revision do not apply",()=>{
 const d=draft(),a=captureFieldRegeneration(d,"world_setting"),b=captureFieldRegeneration(d,"world_setting");
 assert.notEqual(a.revision,b.revision);assert.equal(canApplyFieldRegeneration(d,"world_setting",a,b.revision),false);
 assert.equal(canApplyFieldRegeneration(d,"world_setting",a),false);
});
test("snapshot survives scoped draft persistence without recreating tasks",()=>{
 const d=draft(),s=captureFieldRegeneration(d,"world_setting");d.activeTask={taskId:"one",taskKind:"profile",intent:{kind:"field",field:"world_setting",snapshot:s}};
 const entries=new Map(),storage={setItem:(k,v)=>entries.set(k,v),getItem:k=>entries.get(k)??null,removeItem:k=>entries.delete(k)};
 assert.ok(saveDraft(storage,d,"account-A"));const loaded=loadDraft(storage,"account-A");assert.deepEqual(loaded.activeTask.intent.snapshot,s);
 assert.equal(loadDraft(storage,"account-B"),null);
});
test("opening pending recovery retains server request snapshot rather than blessing later local edits",()=>{
 const d=draft();d.step1Result={candidatesByField:{background:["original"],world_setting:["original"],speech_pattern:["text"],extra_rules:["rules"]},summariesByField:{},queryHash:"q",baseValues:{},eventDeltas:[]};
 const restored=recoverWorkshopDraft(d,{task_id:"recovered",kind:"profile",state:"running",input:{name:d.name,sourceWork:d.sourceWork,immersion:d.immersion},regenerate_field:"world_setting",regeneration_context:{background:"older background",field_value:"older world",revision:"frozen"},source_profile_task_id:"source",profile:null,memories:null,error_code:"",skip_search:false});
 const s=restored.activeTask.intent.snapshot;assert.equal(s.background,"older background");
 assert.equal(canApplyFieldRegeneration(restored,"world_setting",s,"frozen"),false);
 assert.equal(restored.step2.selections.background.value,"用户改正的背景");
});
