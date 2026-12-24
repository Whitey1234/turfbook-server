const roleNames=new Map([['admin','Admin'],['turf owner','Turf Owner'],['customer','Customer']]);
export function normalizeRole(role){return roleNames.get(String(role||'').trim().toLowerCase())||null;}
