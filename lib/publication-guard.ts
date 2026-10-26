// Persist before sending POST /items. An uncertain outcome must never be replayed.
export async function claimPublication(db:any,listingId:number){
 await db.prepare('CREATE TABLE IF NOT EXISTS ml_publication_attempts (listing_id INTEGER PRIMARY KEY,attempt_id TEXT NOT NULL,started_at TEXT NOT NULL,item_id TEXT)').run();
 const attemptId=crypto.randomUUID();
 const row=await db.prepare('INSERT INTO ml_publication_attempts(listing_id,attempt_id,started_at) VALUES(?,?,?) ON CONFLICT(listing_id) DO NOTHING RETURNING attempt_id')
  .bind(listingId,attemptId,new Date().toISOString()).first();
 return row?attemptId:null;
}
export async function releaseRejectedPublication(db:any,listingId:number,attemptId:string){
 await db.prepare('DELETE FROM ml_publication_attempts WHERE listing_id=? AND attempt_id=? AND item_id IS NULL').bind(listingId,attemptId).run();
}
