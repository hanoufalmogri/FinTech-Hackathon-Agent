import {readFile,stat} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {z} from 'zod';
import type {Team} from './domain.ts';
const Manifest=z.array(z.object({team_code:z.string(),member_email:z.string(),cv:z.string().optional(),github:z.string().optional(),redact:z.array(z.string().min(2)).default([])}).strict());
export async function addSources(teams:Team[],file:string,githubEnabled:boolean){
 const entries=Manifest.parse(JSON.parse(await readFile(file,'utf8')));const seen=new Set<string>();
 for(const entry of entries){const team=teams.find(t=>t.code===entry.team_code),member=team?.members.find(m=>m.email===entry.member_email.toLowerCase());if(!team||!member)throw Error('Manifest member does not match import');const key=team.code+'|'+member.alias;if(seen.has(key))throw Error('Duplicate manifest member');seen.add(key);team.identities.push(...entry.redact);
 if(entry.cv){try{const path=resolve(dirname(file),entry.cv);if((await stat(path)).size>5_000_000)throw Error();const bytes=await readFile(path);if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error();const {PDFParse}=await import('pdf-parse');const p=new PDFParse({data:bytes});let text;try{text=(await p.getText()).text;}finally{await p.destroy();}if(text.trim().length<30||text.length>18000)throw Error();team.sources.push({id:`SOURCE-${team.sources.length+1}`,member:member.alias,field:'cv',kind:'cv',text});}catch{team.warnings.push(`${member.alias}: uploaded CV could not be extracted within limits; no penalty. Paste relevant evidence into the application instead.`);}}
 if(entry.github&&githubEnabled){const match=/^https:\/\/github\.com\/([a-z\d-]{1,39})\/([a-z\d_.-]{1,100})\/?$/i.exec(entry.github);if(!match)throw Error('GitHub manifest requires an explicit public repository URL');const [,owner,repo]=match;team.identities.push(owner,repo,entry.github);try{
 const r=await fetch(`https://api.github.com/repos/${owner}/${repo}/readme`,{headers:{Accept:'application/vnd.github.raw+json'},signal:AbortSignal.timeout(10000),redirect:'error'});if(!r.ok)throw Error();const reader=r.body!.getReader();let size=0;const parts:Uint8Array[]=[];while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>18000){await reader.cancel();throw Error();}parts.push(value);}const text=Buffer.concat(parts).toString('utf8');team.sources.push({id:`SOURCE-${team.sources.length+1}`,member:member.alias,field:'repository_readme_self_reported',kind:'github',text});team.warnings.push(`${member.alias}: GitHub README only; code quality and authorship not verified.`);
 }catch{team.warnings.push(`${member.alias}: GitHub evidence unavailable; no penalty.`);}}
 }
}
