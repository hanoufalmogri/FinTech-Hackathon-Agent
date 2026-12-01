import { z } from 'zod';
import type { Source, Assessment, RubricType } from './domain.ts';
export const Catalog = z.object({
  version:z.string().min(1), source:z.object({filename:z.string(),sha256:z.string().length(64)}),
  constraints:z.array(z.string()),
  tracks:z.array(z.object({number:z.number().int(),name:z.string(),slug:z.string(),arabic:z.string()})),
  challenges:z.array(z.object({code:z.string().regex(/^[1-3]\.[1-3]$/),track:z.number().int(),title:z.string(),problem:z.string(),question:z.string(),suggestedData:z.string()})),
}).superRefine((c,ctx)=>{
 if(c.challenges.length!==9||new Set(c.challenges.map(x=>x.code)).size!==9)ctx.addIssue({code:'custom',message:'Expected nine unique challenges'});
 if(c.tracks.length!==3||new Set(c.tracks.map(x=>x.number)).size!==3)ctx.addIssue({code:'custom',message:'Expected three unique tracks'});
 for(const x of c.challenges)if(x.track!==Number(x.code[0])||!c.tracks.some(t=>t.number===x.track))ctx.addIssue({code:'custom',message:'Challenge/track mismatch'});
});
export type ChallengeContext={version:string;constraints:string[];selectedTrack:number|null;primary:string|null;secondary:string|null;needsClarification:boolean;warnings:string[];challenges:z.infer<typeof Catalog>['challenges']};
export function challengeContext(sources:Source[],catalog:z.infer<typeof Catalog>):ChallengeContext{
 const get=(field:string)=>sources.find(s=>s.field===field)?.text.trim()||'';
 const track=get('track');const selected=catalog.tracks.find(t=>[t.name,t.slug,t.arabic,`Track ${t.number} · ${t.name}`].some(v=>v.toLowerCase()===track.toLowerCase()));
 const primary=get('challenge_1'),secondary=get('challenge_2'),warnings:string[]=[];
 if(!selected)warnings.push('Missing or unrecognized track; clarify before scoring relevance.');
 if(!primary)warnings.push('No primary challenge selected; clarify before scoring relevance.');
 for(const code of [primary,secondary].filter(Boolean)){const c=catalog.challenges.find(c=>c.code===code);if(!c)warnings.push('Unrecognized challenge code; clarify before scoring relevance.');else if(selected&&c.track!==selected.number)warnings.push('Selected challenge belongs to another track; clarify the selection.');}
 return {version:catalog.version,constraints:catalog.constraints,selectedTrack:selected?.number??null,primary:catalog.challenges.some(c=>c.code===primary)?primary:null,secondary:catalog.challenges.some(c=>c.code===secondary)?secondary:null,needsClarification:warnings.length>0,warnings,challenges:catalog.challenges};
}
export function validateGrounding(report:Assessment,sources:Source[],rubric:RubricType,context:ChallengeContext){
 const fit=report.challengeFit;if(!fit)throw Error('Missing challenge assessment');
 if(fit.selectedChallenge!==context.primary)throw Error('Assessment changed selected challenge');
 const target=context.challenges.find(c=>c.code===fit.selectedChallenge);
 if(fit.question!==(target?.question??null))throw Error('Challenge question does not match official catalog');
 if(context.needsClarification&&fit.status!=='needs_clarification')throw Error('Unresolved challenge selection must be flagged');
 if(fit.alternativeChallenge!==null&&(!context.challenges.some(c=>c.code===fit.alternativeChallenge)||fit.alternativeChallenge===fit.selectedChallenge||!fit.alternativeReason))throw Error('Invalid alternative challenge');
 const ids=new Set(report.evidence.map(e=>e.id));
 if(fit.evidenceIds.some(id=>!ids.has(id)))throw Error('Unknown challenge evidence');
 if(fit.status!=='needs_clarification'){
  if(!fit.evidenceIds.length)throw Error('Challenge assessment has no evidence');
  const relevant=report.evidence.filter(e=>fit.evidenceIds.includes(e.id)).some(e=>sources.some(s=>s.id===e.source&&['team_idea','prototype_plan','data_ai_plan'].includes(s.field)));
  if(!relevant)throw Error('Relevance must cite the proposed idea or plan, not a track label or CV');
 }
 for(const e of report.evidence)if(e.basis!=='self_reported')throw Error('Current sources do not independently verify claims');
 for(const r of report.ratings){
  const c=rubric.criteria.find(c=>c.id===r.criterion)!;
  if(r.rating===null){if(r.anchor!==null||!r.missing?.length)throw Error('Unrated criterion requires a missing-evidence explanation');}
  else {if(r.anchor!==c.anchors[r.rating])throw Error('Rating does not match selected anchor');if(!r.support||!r.missing||!r.contradictions)throw Error('Incomplete criterion assessment');}
  if(r.criterion==='problem'&&fit.status==='needs_clarification'&&r.rating!==null)throw Error('Unclear relevance must not have a numeric rating');
  if(r.criterion==='problem'&&r.rating!==null){if(fit.status==='misaligned'&&r.rating>1)throw Error('Relevance rating contradicts misalignment');if(fit.status==='partial'&&r.rating>2)throw Error('Relevance rating contradicts partial alignment');if(fit.status==='aligned'&&r.rating<3)throw Error('Relevance rating contradicts direct alignment');}
 }
}
