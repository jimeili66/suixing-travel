// Only an explicit home planner submission may generate a new proposal.
export async function startHomePlan({trip,date,restore,timeline,current,validTime,reveal}){
  const day=trip.days.find(d=>d.date===date);
  if(!day || day.stops.length || trip.status==='ARCHIVED' || trip.dataMode==='DEMO' ||
     !['OWNER','EDITOR'].includes(trip.role || 'OWNER'))return false;

  // An active restore owns the day's request slot. Let it finish before running.
  const restored=await restore;
  if(!current())return false;
  if(restored || timeline.isPending() || timeline.getResult()){
    reveal();
    return false;
  }
  if(!validTime())return false;
  const result=timeline.run();
  reveal();
  return result;
}
