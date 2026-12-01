import {z} from 'zod';
const rating=z.number().int().min(0).max(4);
const Dataset=z.object({bootstrap:z.object({iterations:z.number().int().min(200).max(10000).default(2000),seed:z.number().int().min(1).max(2147483646).default(42)}).default({iterations:2000,seed:42}),pairs:z.array(z.object({team:z.string(),criterion:z.string(),human:rating,agent:rating})).default([]),repeats:z.array(z.object({team:z.string(),criterion:z.string(),ratings:z.array(rating).min(2)})).default([]),sensitivity:z.object({criteria:z.array(z.string()).min(1),teams:z.array(z.object({team:z.string(),ratings:z.array(rating)})),scenarios:z.array(z.object({name:z.string(),weights:z.array(z.number().positive())})).min(1)}).optional()});
export function agreement(a:number[],b:number[]){
 if(a.length!==b.length||!a.length)throw Error('Paired ratings required');
 if([...a,...b].some(x=>!Number.isInteger(x)||x<0||x>4))throw Error('Ordinal ratings must be 0–4');
 const n=a.length, ca=Array(5).fill(0), cb=Array(5).fill(0);
 let observed=0,expected=0;
 for(let i=0;i<n;i++){observed+=(a[i]-b[i])**2/16;ca[a[i]]++;cb[b[i]]++;}
 for(let i=0;i<5;i++)for(let j=0;j<5;j++)expected+=ca[i]*cb[j]*(i-j)**2/16;
 observed/=n;expected/=n*n;
 return {n,meanAbsoluteError:a.reduce((s,x,i)=>s+Math.abs(x-b[i]),0)/n,meanSignedDifference:b.reduce((s,x,i)=>s+x-a[i],0)/n,exactAgreement:a.filter((x,i)=>x===b[i]).length/n,quadraticWeightedKappa:expected===0?null:1-observed/expected};
}

// Each row is one unique team for a given criterion. Resample intact paired ratings.
export function bootstrapAgreement(a:number[],b:number[],iterations=2000,seed=42){
 agreement(a,b);
 if(a.length<5)return {method:'paired-team percentile bootstrap',level:0.95,iterations:0,seed,intervals:null,warning:'Fewer than five teams: intervals withheld. More representative teams are needed.'};
 let state=seed;const random=()=>{state=(state*16807)%2147483647;return (state-1)/2147483646;};
 const samples:Record<string,number[]>={meanAbsoluteError:[],meanSignedDifference:[],exactAgreement:[],quadraticWeightedKappa:[]};
 for(let run=0;run<iterations;run++){
  const x:number[]=[],y:number[]=[];for(let i=0;i<a.length;i++){const idx=Math.floor(random()*a.length);x.push(a[idx]);y.push(b[idx]);}
  const result=agreement(x,y);for(const key of Object.keys(samples)){const value=result[key as keyof typeof result];if(value!==null)samples[key].push(value);}
 }
 const intervals=Object.fromEntries(Object.entries(samples).map(([key,values])=>{
  values.sort((a,b)=>a-b);
  const q=(p:number)=>{const index=(values.length-1)*p,lo=Math.floor(index),hi=Math.ceil(index);return values[lo]+(values[hi]-values[lo])*(index-lo);};
  const valid=values.length,usable=valid>=iterations*0.95;
  return [key,{lower:usable?q(0.025):null,upper:usable?q(0.975):null,validReplicates:valid,undefinedReplicates:iterations-valid}];
 }));
 return {method:'paired-team percentile bootstrap',level:0.95,iterations,seed,intervals,warning:'Exploratory intervals assume sampled teams represent the target population. Five teams is only a minimum computation guard, not an adequate study size. These are not individual success probabilities; kappa intervals are withheld if more than 5% of replicates are undefined.'};
}
export function analyze(input:unknown){const data=Dataset.parse(input);const seen=new Set<string>();for(const row of data.pairs){const k=JSON.stringify([row.team,row.criterion]);if(seen.has(k))throw Error('Duplicate team/criterion calibration pair');seen.add(k);}
 const criteria=[...new Set(data.pairs.map(x=>x.criterion))];const result:{agreement:unknown;repeatability:unknown;sensitivity:unknown;limitations:string[]}={agreement:Object.fromEntries(criteria.map(c=>{const rows=data.pairs.filter(x=>x.criterion===c);const a=rows.map(x=>x.human),b=rows.map(x=>x.agent);return [c,{...agreement(a,b),uncertainty:bootstrapAgreement(a,b,data.bootstrap.iterations,data.bootstrap.seed)}];})),repeatability:data.repeats.map(r=>{const mean=r.ratings.reduce((a,b)=>a+b,0)/r.ratings.length;return {team:r.team,criterion:r.criterion,runs:r.ratings.length,mean,min:Math.min(...r.ratings),max:Math.max(...r.ratings),sampleSD:Math.sqrt(r.ratings.reduce((s,x)=>s+(x-mean)**2,0)/(r.ratings.length-1))};}),sensitivity:null,limitations:['Descriptive diagnostics only; no validated cutoff or success probability.','Kappa is undefined when expected disagreement is zero. Small samples may be unstable.','Repeated model runs are not independent teams. Intervals resample paired teams separately for each criterion; no pooled or simultaneous inference is made.']};
 if(data.sensitivity){const s=data.sensitivity; if(new Set(s.criteria).size!==s.criteria.length||new Set(s.teams.map(x=>x.team)).size!==s.teams.length||new Set(s.scenarios.map(x=>x.name)).size!==s.scenarios.length)throw Error('Duplicate sensitivity IDs');for(const t of s.teams)if(t.ratings.length!==s.criteria.length)throw Error('Rating vector mismatch');for(const w of s.scenarios)if(w.weights.length!==s.criteria.length||Math.abs(w.weights.reduce((a,b)=>a+b,0)-100)>1e-8)throw Error('Scenario weights must sum to 100');result.sensitivity=s.teams.map(t=>{const totals=s.scenarios.map(w=>({scenario:w.name,score:Math.round(t.ratings.reduce((sum,r,i)=>sum+r*w.weights[i]/4,0)*100)/100}));return {team:t.team,totals,range:Math.max(...totals.map(x=>x.score))-Math.min(...totals.map(x=>x.score))};});}
 return result;
}
