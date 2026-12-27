export function invalidPage(message) {
  throw Object.assign(new Error(message),{status:400,code:"INVALID_PAGE"});
}

export function searchPattern(value) {
  if(typeof value!=="string" || value.length>100 || value.includes("\0")) invalidPage("Use up to 100 search characters.");
  return new RegExp(value.trim().replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"i");
}

// Owner/institution scope is always supplied by the authorized controller.
export async function paginate(collection, scope, query, options) {
  const { sort, fields=[], projection, filterField="status", size=25 } = options;
  const { page="1", limit=String(size), order, sort:field, q } = query;
  if(typeof page!=="string" || typeof limit!=="string" || !/^[1-9]\d{0,5}$/.test(page) ||
      !/^[1-9]\d{0,2}$/.test(limit) || +limit>100) invalidPage("Choose a positive page and a limit of 1 to 100.");
  if(order!==undefined && !["asc","desc"].includes(order)) invalidPage("Choose asc or desc.");
  if(field!==undefined && ![...Object.keys(sort),...fields].includes(field)) invalidPage("Unsupported sort field.");
  const filter={...scope};
  if(q!==undefined) {
    const pattern=searchPattern(q);
    if(q.trim()) filter.$or=fields.map(key=>({[key]:pattern}));
  }
  if(query.status && filterField && !(filterField in scope)) {
    if(typeof query.status!=="string" || query.status.length>60) invalidPage("Invalid status.");
    filter[filterField]=query.status;
  }
  const direction=order ? (order==="asc"?1:-1) : Object.values(sort)[0];
  const ordering=field || order ? {[field || Object.keys(sort)[0]]:direction} : sort;
  const [rows,total]=await Promise.all([
    collection.find(filter,{projection,maxTimeMS:10000}).sort({...ordering,_id:direction}).skip((+page-1)*limit).limit(+limit).toArray(),
    collection.countDocuments(filter,{maxTimeMS:10000}),
  ]);
  return {rows,pagination:{page:+page,limit:+limit,total,pages:Math.ceil(total/limit),hasMore:page*limit<total}};
}
