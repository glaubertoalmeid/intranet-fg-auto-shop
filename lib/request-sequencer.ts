export function createRequestSequencer(){
 let seq=0;
 return {
  next():number{return ++seq;},
  invalidate():void{seq++},
  isCurrent(token:number):boolean{return token===seq;},
 };
}
