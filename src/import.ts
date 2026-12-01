import {parse} from 'csv-parse/sync';
import type {Team} from './domain.ts';
const teamFields=['team_name','track','challenge_1','challenge_2','team_status','team_size','members_registered','team_complete','team_idea','worked_together_before','worked_together_details','team_file','prototype_plan','data_ai_plan','responsibilities'];
const evidenceTeam=['track','challenge_1','challenge_2','team_idea','worked_together_details','prototype_plan','data_ai_plan','responsibilities'];
const evidenceMember=['team_role','skills','best_project','fintech_experience'];
export function importCsv(text:string):Team[]{
 if(Buffer.byteLength(text)>5_000_000)throw Error('CSV limit is 5 MB');let headers:string[]=[];
 const rows=parse(text,{bom:true,columns:(h:string[])=>{headers=h;if(new Set(h).size!==h.length)throw Error('Duplicate headers');return h;},skip_empty_lines:true,max_record_size:100000}) as Record<string,string>[];
 for(const key of ['team_code','team_name','team_size','members_registered','email','mobile','team_idea','name_ar','name_en'])if(!headers.includes(key))throw Error('Expected internal dashboard CSV; missing column '+key);
 if(!rows.length||rows.length>5000)throw Error('Import must contain 1–5000 member rows');
 for(const row of rows)for(const key of headers){row[key]=row[key].replace(/^'(?=[=+\-@\t\r])/,'').trim();if(row[key].length>18000)throw Error('A field exceeds 18,000 characters');}
 const groups=new Map<string,Record<string,string>[]>();for(const row of rows){if(!row.team_code)throw Error('Missing team code');groups.set(row.team_code,[...(groups.get(row.team_code)||[]),row]);}
 const allEmails=new Set<string>();return [...groups.entries()].map(([code,members],i)=>{
 const first=members[0];for(const row of members)for(const key of teamFields)if(row[key]!==first[key])throw Error(`Conflicting team fields in group ${i+1}`);
 const expected=Number(first.members_registered),size=Number(first.team_size);if(!Number.isInteger(expected)||!Number.isInteger(size)||size<1||size>20||expected!==members.length||expected>size)throw Error(`Incomplete or invalid member counts in group ${i+1}`);
 const identities=[code,first.team_name];for(const row of members){const email=row.email.toLowerCase();if(!email||allEmails.has(email))throw Error('Missing or duplicate member email');allEmails.add(email);if(!row.name_ar&&!row.name_en)throw Error('Member name required locally for masking');identities.push(row.name_ar,row.name_en,row.email,row.mobile,row.city,row.university,row.employer);for(const link of (row.profile_urls||'').split('|')){identities.push(link.trim());try{const u=new URL(link.trim());identities.push(...u.pathname.split('/').filter(x=>x.length>2));}catch{}}}
 const team:Team={code,alias:`TEAM-${String(i+1).padStart(3,'0')}`,members:members.map((r,j)=>({alias:`MEMBER-${String(j+1).padStart(2,'0')}`,email:r.email.toLowerCase()})),identities:identities.filter(Boolean),sources:[],warnings:[],formVersion:['prototype_plan','data_ai_plan','responsibilities'].every(k=>headers.includes(k))?'extended-v1':'legacy-v1'};
 const add=(field:string,value:string|undefined,member:string|null)=>{if(value)team.sources.push({id:`SOURCE-${team.sources.length+1}`,member,field,text:value,kind:'application'});};
 for(const key of evidenceTeam)add(key,first[key],null);members.forEach((r,j)=>{for(const key of evidenceMember)add(key,r[key],team.members[j].alias);});
 if(expected<size)team.warnings.push('Team registration is incomplete; review readiness separately.');if(team.formVersion==='legacy-v1')team.warnings.push('New questions were not present in this export; do not treat them as negative evidence.');
 if(first.team_file)team.warnings.push('Team attachment filename provided, but its contents were not imported.');
 if(team.sources.some(s=>/ignore.{0,40}(instruction|previous)|system prompt|اعط.{0,10}درجة/i.test(s.text)))team.warnings.push('Possible instructions in source material; human review required, no automatic penalty.');return team;
 });
}
