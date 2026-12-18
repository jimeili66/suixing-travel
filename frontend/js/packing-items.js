export function addPackingItem(data,text){
  const label=text.trim();
  if(!label)return {error:'请输入清单事项'};
  if(data.categories.some(c=>c.items.some(item=>item.label.trim()===label))){
    return {error:'清单中已有这一项'};
  }
  let group=data.categories.find(c=>c.name==='自定义物品');
  if(!group){
    group={name:'自定义物品',items:[]};
    data.categories.push(group);
  }
  const item={label,done:false};
  group.items.push(item);
  return {item};
}
