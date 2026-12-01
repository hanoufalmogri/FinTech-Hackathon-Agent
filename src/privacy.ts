import {createHash} from 'node:crypto';
import type {Source,Team} from './domain.ts';
export const MASK_VERSION='mask-v1';
function normalized(s:string){return s.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,'').replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/[أإآ]/g,'ا').replace(/[ى]/g,'ي').replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776));}
const email=/[\p{L}\p{N}._%+-]+\s*@\s*[\p{L}\p{N}.-]+\s*\.\s*[a-z]{2,}/giu;
const url=/(?:https?:\/\/|www\.)[^\s<>]+/giu;
const phone=/(?<!\d)(?:\+?\d[\s().-]*){8,15}(?!\d)/g;
const handle=/@[\p{L}\p{N}_-]+/gu;
const contactLine=/^.*(?:\b(?:address|passport|national id|date of birth|name|contact)\s*[:：]|(?:العنوان|الاسم|رقم الهوية|تاريخ الميلاد)\s*[:：]).*$/gimu;
function variants(identities:string[]){return [...new Set(identities.map(s=>normalized(s).trim()).filter(s=>s.length>=2))].sort((a,b)=>b.length-a.length);}
export function mask(text:string,identities:string[]){let s=normalized(text).replace(contactLine,'[CONTACT LINE REMOVED]').replace(email,'[EMAIL REMOVED]').replace(url,'[LINK REMOVED]').replace(phone,'[NUMBER REMOVED]').replace(handle,'[HANDLE REMOVED]');for(const v of variants(identities))s=s.replace(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s+'),'giu'),'[REDACTED]');return s.replace(contactLine,'[CONTACT LINE REMOVED]').replace(email,'[EMAIL REMOVED]').replace(url,'[LINK REMOVED]').replace(phone,'[NUMBER REMOVED]').replace(handle,'[HANDLE REMOVED]');}
export function assertPrivate(serialized:string,identities:string[]){const s=normalized(serialized);for(const value of variants(identities))if(s.toLowerCase().includes(value.toLowerCase()))throw Error('Privacy gate blocked a known identifier. Review locally.');for(const pattern of [email,url,phone,handle]){pattern.lastIndex=0;if(pattern.test(s))throw Error('Privacy gate blocked a contact pattern. Review locally.');}}
export function hash(x:unknown){return createHash('sha256').update(JSON.stringify(x)).digest('hex');}
export function sanitize(team:Team):Source[]{return team.sources.map(s=>({...s,text:mask(s.text,team.identities)}));}
