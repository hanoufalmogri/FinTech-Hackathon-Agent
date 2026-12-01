import { z } from 'zod';
import { dirname, resolve, join } from 'node:path';
import { load } from './reports.ts';
import { analyze } from './analysis.ts';
import { Rubric, validateReport } from './domain.ts';
import { validateGrounding } from './challenges.ts';
const status=z.enum(['aligned','partial','misaligned','needs_clarification']);
export const Benchmark=z.object({
 version:z.string(),rubricVersion:z.string(),catalogVersion:z.string(),promptVersion:z.string(),
 referenceStatus:z.enum(['draft','human_reviewed']),
 cases:z.array(z.object({id:z.string().min(1),family:z.string().min(1),split:z.enum(['calibration','holdout']),
  report:z.string().min(1), expectedFit:status.nullable(),ratings:z.record(z.string(),z.number().int().min(0).max(4).nullable()),
  referenceRationale:z.string(),equivalenceReviewed:z.boolean().default(false)})).min(1),
}).superRefine((b,ctx)=>{
 if(new Set(b.cases.map(c=>c.id)).size!==b.cases.length)ctx.addIssue({code:'custom',message:'Duplicate case IDs'});
 const families=new Map<string,string>();for(const c of b.cases){if(families.has(c.family)&&families.get(c.family)!==c.split)ctx.addIssue({code:'custom',message:'Variants of one team cannot cross calibration/holdout splits'});families.set(c.family,c.split);}
 if(b.referenceStatus==='human_reviewed'&&b.cases.some(c=>!c.referenceRationale.trim()||(c.expectedFit===null&&!Object.keys(c.ratings).length)))ctx.addIssue({code:'custom',message:'Human-reviewed cases need labels and rationale'});
});
export async function benchmarkTemplate(runFolder:string){
 const path=resolve(runFolder),meta=await load(join(path,'metadata.json'));
 if(!meta.catalogVersion)throw Error('Generate a v2 evaluation run first');
 return {version:'benchmark-draft-v1',rubricVersion:meta.rubric.version,catalogVersion:meta.catalogVersion,promptVersion:'team-review-v2',referenceStatus:'draft',cases:Object.keys(meta.mapping).map(alias=>({id:alias,family:alias,split:'calibration',report:join(path,alias,'report.json'),expectedFit:null,ratings:{},referenceRationale:'',equivalenceReviewed:false}))};
}
export async function runBenchmark(file:string,split:'calibration'|'holdout'){
 const b=Benchmark.parse(await load(file));
 if(split==='holdout'&&b.referenceStatus!=='human_reviewed')throw Error('Holdout evaluation requires human-reviewed references');
 const cases=b.cases.filter(c=>c.split===split);if(!cases.length)throw Error('No cases in requested split');
 const pairs:{team:string;criterion:string;human:number;agent:number}[]=[],outcomes:any[]=[],valid:any[]=[];
 for(const c of cases){
  try{
   const reportPath=resolve(dirname(file),c.report),report=await load(reportPath),preview=await load(join(dirname(reportPath),'preview.json')),meta=await load(join(dirname(dirname(reportPath)),'metadata.json'));
   if(Date.parse(meta.expiresAt)<=Date.now())throw Error('Expired run');
   if(report.mode==='demo'||report.rubricVersion!==b.rubricVersion||report.catalogVersion!==b.catalogVersion||report.promptVersion!==b.promptVersion)throw Error('Version mismatch or demo report');
   const payload=JSON.parse(preview.request.messages[1].content),rubric=Rubric.parse(meta.rubric);
   if(rubric.version!==b.rubricVersion||payload.official_challenge_context?.version!==b.catalogVersion)throw Error('Stored context version mismatch');
   const assessment=validateReport(report.assessment,payload.untrusted_sources,rubric,report.mode==='evidence-only');
   validateGrounding(assessment,payload.untrusted_sources,rubric,payload.official_challenge_context);
   if(Object.keys(c.ratings).some(id=>!rubric.criteria.some(r=>r.id===id)))throw Error('Unknown reference criterion');
   let unassessable=0;for(const [criterion,human] of Object.entries(c.ratings)){const agent=assessment.ratings.find(r=>r.criterion===criterion)?.rating??null;if(human===null||agent===null){unassessable++;continue;}pairs.push({team:c.id,criterion,human,agent});}
   const observed=assessment.challengeFit!.status;outcomes.push({id:c.id,valid:true,expectedFit:c.expectedFit,observedFit:observed,fitMatches:c.expectedFit===null?null:observed===c.expectedFit,unassessableRatingPairs:unassessable});valid.push({c,assessment});
  }catch{outcomes.push({id:c.id,valid:false,error:'Missing/expired/demo report, version mismatch, or report validation failed. No raw data printed.'});}
 }
 // Compare meaning-preserving variants only when an organizer has explicitly checked equivalence.
 const consistency:any[]=[];for(const family of new Set(valid.map(x=>x.c.family))){const variants=valid.filter(x=>x.c.family===family&&x.c.equivalenceReviewed);if(variants.length<2)continue;const base=variants[0];for(const v of variants.slice(1))consistency.push({family,baseline:base.c.id,variant:v.c.id,fitChanged:base.assessment.challengeFit.status!==v.assessment.challengeFit.status,ratingDifferences:base.assessment.ratings.map((r:any)=>{const other=v.assessment.ratings.find((x:any)=>x.criterion===r.criterion);return {criterion:r.criterion,difference:r.rating===null||other?.rating==null?null:other.rating-r.rating};})});}
 const labeled=outcomes.filter(x=>x.valid&&x.expectedFit!==null);const confusion:Record<string,number>={};for(const x of labeled){const key=x.expectedFit+' -> '+x.observedFit;confusion[key]=(confusion[key]||0)+1;}
 // Paired intervals assume one independent team per observation; variants violate that assumption.
 const hasVariants=new Set(cases.map(c=>c.family)).size<cases.length;
 const agreement=analyze({pairs}).agreement as Record<string,any>;
 if(hasVariants)for(const result of Object.values(agreement))result.uncertainty={intervals:null,warning:'Variants share team families; intervals suppressed. Use one baseline per family for inference.'};
 return {version:b.version,split,referenceStatus:b.referenceStatus,totalCases:cases.length,validCases:valid.length,failedCases:cases.length-valid.length,labeledFitCases:labeled.length,fitAgreement:labeled.length?labeled.filter(x=>x.fitMatches).length/labeled.length:null,confusion,agreement,consistency,outcomes,limitations:['This command evaluates existing reports; it makes no model calls.','Draft labels are illustrative, not evidence of accuracy. Holdout references must be finalized independently.','Do not tune on holdout results. Families and their language/style variants must stay in one split.','Exact quotes and anchor matching validate structure, not semantic correctness. A human must judge whether the evidence supports the conclusion.']};
}
