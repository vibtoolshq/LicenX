/** Single privileged background owner; all lifecycle mutations serialized. */
export class Serial {
  private tail:Promise<unknown>=Promise.resolve();
  run<T>(task:()=>Promise<T>):Promise<T>{
    const result=this.tail.then(task,task);
    this.tail=result.then(()=>undefined,()=>undefined);
    return result;
  }
}
export function monotonic():number { return performance.now(); }
