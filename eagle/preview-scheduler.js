const PreviewScheduler=(()=>{
    // Event-driven work first. A rotating, bounded audit covers network disks,
    // missed notifications and changes to tags or existing pictures.
    function create(now=Date.now) {
        const due=new Map(),dirty=new Set(),parents=new Map(),actions=new Map();
        let prior=new Map();
        function mark(id) {if(id)dirty.add(parents.get(id)||id);}
        function observe(items) {
            const next=new Map();
            for(const item of items) {
                const id=item.folders?.length===1?item.folders[0]:null;
                if(!id)continue;
                const signature=JSON.stringify([id,item.name,item.modifiedAt]);
                next.set(item.id,{id,signature});
                const old=prior.get(item.id);
                if(old?.signature!==signature){mark(old?.id);mark(id);}
            }
            for(const [aid,old] of prior)if(!next.has(aid))mark(old.id);
            prior=next;
        }
        function bind(id,child) {
            if(child) {
                parents.set(child,id);
                if(dirty.delete(child))dirty.add(id);
            }
        }
        function forget(id) {
            dirty.delete(id);due.delete(id);actions.delete(id);
            for(const [child,parent] of parents)if(parent===id)parents.delete(child);
        }
        function select(configs,force=false) {
            const active=new Set(configs.map(c=>c.id)),list=[];
            for(const id of actions.keys())if(!active.has(id))forget(id);
            for(const {id,action} of configs) {
                const changed=actions.get(id)!==action;
                actions.set(id,action);
                if(force || changed || dirty.has(id) || (due.get(id)||0)<=now())
                    list.push({id,rank:dirty.has(id)?0:changed?1:2,when:due.get(id)||0});
            }
            for(const id of dirty)if(!active.has(id))dirty.delete(id);
            list.sort((a,b)=>a.rank-b.rank || a.when-b.when);
            return list.slice(0,force?list.length:8).map(c=>c.id);
        }
        function begin(id){dirty.delete(id);}
        function finish(id,failed=false) {due.set(id,now()+(failed?300000:60000));}
        return {mark,observe,bind,forget,select,begin,finish,
            known:id=>parents.has(id) || actions.has(id),hasWork:()=>dirty.size>0};
    }
    return {create};
})();
if(typeof module!=="undefined")module.exports=PreviewScheduler;
