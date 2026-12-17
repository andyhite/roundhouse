// Browser-only sample of src/config/config.js SCHEMA. No connection to user config.
const gearPath='M10 2h4l.6 2.8 1.8 1 2.7-.9 2 3.4-2.1 2v3.4l2.1 2-2 3.4-2.7-.9-1.8 1L14 22h-4l-.6-2.8-1.8-1-2.7.9-2-3.4 2.1-2v-3.4l-2.1-2 2-3.4 2.7.9 1.8-1ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0';
const schemaSample=[
 {"key":"check","label":"Check command","type":"string","default":null,"doc":"Command (sh -c) that passes with exit 0; required.","user":false},
 {"key":"precheck","label":"Precheck command","type":"string","default":null,"doc":"The check's fast part, run by a implementation's verify tool; the full check runs at merge.","user":false},
 {"key":"worktrees","label":"Worktrees folder","type":"string","default":".worktrees","doc":"Where session worktrees go, relative to the repo root.","user":true},
 {"key":"shared","label":"Shared paths","type":"string[]","default":[],"doc":"Main-checkout paths (globs) symlinked into every worktree.","user":false},
 {"key":"clone","label":"Clone worktrees","type":"boolean","default":true,"doc":"New worktrees are clones of the main checkout (omp worktree add), ignored files carried; false: plain checkouts.","user":true},
 {"key":"lock","label":"Resource lock","type":"string|null","default":null,"doc":"Executable guarding a resource one session uses at a time.","user":false},
 {"key":"push","label":"Push main after publishing","type":"boolean","default":true,"doc":"Push main after publishing.","user":true},
 {"key":"holdWhenLocked","label":"Hold while screen is locked","type":"boolean","default":false,"doc":"Hold new sessions while the screen is locked (macOS and Linux).","user":true},
 {"key":"keepAwake","label":"Keep awake","type":"enum","default":"idle","doc":"What a running loop and its sessions keep awake: off, idle, display or system.","user":true,"choices":["off","idle","display","system"],"optionLabels":{"off":"Off","idle":"No idle sleep","display":"Display on too","system":"No sleep at all"}},
 {"key":"model.default","label":"Default model","type":"string|null","default":null,"doc":"omp model selector for implementation and review sessions.","user":true},
 {"key":"model.generator","label":"Implementation model","type":"string|null","default":null,"doc":"omp model selector for implementation sessions.","user":true},
 {"key":"model.evaluator","label":"Review model","type":"string|null","default":null,"doc":"omp model selector for review sessions.","user":true},
 {"key":"model.judge","label":"Judge model","type":"string|null","default":"@smol","doc":"omp model selector for the judge's yes/no checks, and the routing tiers and intake with the systemone type.","user":true},
 {"key":"model.generatorPreset","label":"Implementation preset","type":"string|null","default":null,"doc":"omp model preset (modelPresets) implementation sessions start on, beside their model; not set: omp's default preset.","user":true},
 {"key":"model.evaluatorPreset","label":"Review preset","type":"string|null","default":null,"doc":"omp model preset (modelPresets) review sessions start on, beside their model; not set: omp's default preset.","user":true},
 {"key":"model.judgeType","label":"Judge type","type":"enum","default":"llm","doc":"What kind of model the judge is: an LLM (any model), or a SystemOne judge model such as typesafe/jev-latest, which also picks routing tiers and judges intake.","user":true,"choices":["llm","systemone"],"optionLabels":{"llm":"LLM","systemone":"SystemOne"}},
 {"key":"budget.issue","label":"Budget per issue","type":"number|null","default":null,"doc":"USD an issue's sessions may spend before it stops being launched.","user":true,"exclusiveMin":0},
 {"key":"budget.run","label":"Budget per run","type":"number|null","default":null,"doc":"USD a run may spend before the loop drains.","user":true,"exclusiveMin":0},
 {"key":"limits.noProgress","label":"No-progress sessions","type":"integer","default":3,"doc":"Sessions in a row that may leave an issue unchanged.","user":true,"min":1},
 {"key":"limits.rounds","label":"Review rounds","type":"integer","default":3,"doc":"Evaluations in a row that may send an issue back.","user":true,"min":1},
 {"key":"limits.infra","label":"Infrastructure failures","type":"integer","default":3,"doc":"Crashed sessions or Tern failures in a row that drain the loop.","user":true,"min":1},
 {"key":"notify","label":"Notification command","type":"string|null","default":null,"doc":"Command (sh -c) run for every loop notification, the message as $1.","user":true},
 {"key":"route.tiers.light","label":"Light tier model","type":"string","default":null,"doc":"omp selector for light issues.","user":true},
 {"key":"route.tiers.standard","label":"Standard tier model","type":"string","default":null,"doc":"omp selector for standard issues.","user":true},
 {"key":"route.tiers.heavy","label":"Heavy tier model","type":"string","default":null,"doc":"omp selector for heavy issues.","user":true},
 {"key":"route.roles.generator","label":"Implementation tier","type":"enum","default":"auto","doc":"The implementation's tier: auto (the judge picks) or one pinned.","user":true,"choices":["auto","light","standard","heavy"],"optionLabels":{"auto":"Auto (the judge picks)","light":"Light","standard":"Standard","heavy":"Heavy"}},
 {"key":"route.roles.evaluator","label":"Review tier","type":"enum","default":"auto","doc":"The review's tier: auto (the judge picks) or one pinned.","user":true,"choices":["auto","light","standard","heavy"],"optionLabels":{"auto":"Auto (the judge picks)","light":"Light","standard":"Standard","heavy":"Heavy"}},
 {"key":"route.subagents","label":"Subagent tier","type":"enum","default":null,"doc":"The tier every subagent of a routed session runs on.","user":true,"choices":["light","standard","heavy"],"optionLabels":{"light":"Light","standard":"Standard","heavy":"Heavy"}},
 {"key":"authors","label":"Trusted authors","type":"string[]","default":[],"doc":"Kata actors, besides you and roundhouse's own, whose new issues intake admits.","user":true},
 {"key":"intake.defaultPriority","label":"Default priority","type":"integer","default":2,"doc":"Priority intake gives an issue that has none when no judge is set.","user":true,"min":0,"max":4},
 {"key":"ask.timeoutSeconds","label":"Question timeout","type":"integer","default":600,"doc":"Seconds a session's question waits for you before it's left on the issue (blocked, waiting on you); 0 skips the ask.","user":true,"min":0},
 {"key":"checks.concurrent","label":"Concurrent checks","type":"integer","default":1,"doc":"How many checks roundhouse verify runs at once.","user":true,"min":1},
 {"key":"checks.scope","label":"Check slot scope","type":"enum","default":"repo","doc":"Share the check slots within this repo or across the machine.","user":true,"choices":["repo","machine"],"optionLabels":{"repo":"This repo","machine":"This machine"}},
 {"key":"checks.timeout","label":"Check timeout","type":"number","default":1200,"doc":"Seconds one run of the check may take.","user":true,"exclusiveMin":0},
 {"key":"board.columns","label":"Board columns","type":"json","default":[{"title":"Triage","statuses":["triage"]},{"title":"Ready","statuses":["ready"]},{"title":"Building","statuses":["building"]},{"title":"Review","statuses":["review"]},{"title":"Reviewing","statuses":["reviewing"]},{"title":"Rejected","statuses":["rejected"]},{"title":"Approved","statuses":["approved"]},{"title":"Blocked","statuses":["blocked"]}],"doc":"The Board tab's columns, in order: a JSON list of { \"title\": \"<text>\", \"statuses\": [\"<status>\", …] }; a status in no column is not on the board.","user":true},
 {"key":"board.doneDays","label":"Done window","type":"integer","default":3,"doc":"Days back the Board's Done column and the Issues tab's closed control reach; 0 removes both.","user":true,"min":0,"max":30},
 {"key":"source.command","label":"Tracker command","type":"string","default":null,"doc":"Command (sh -c) printing the outside tracker's tickets as JSON, which roundhouse sync mirrors into kata.","user":false},
 {"key":"source.every","label":"Sync interval","type":"integer","default":300,"doc":"Seconds between a running loop's syncs of the tracker, 60 or more.","user":false,"min":60},
 {"key":"mcpServers","label":"Allowed servers","type":"string[]|null","default":null,"doc":"The only MCP servers implementation and review sessions and their subagents load (omp 19.4.3 or newer); not set: every server omp discovers. Limits MCP discovery, not what a session's shell can reach.","user":false}
];
const settingSections={Models:['model'],Routing:['route'],'Budget and limits':['budget','limits'],Checks:['check','precheck','checks'],Worktrees:['worktrees','clone','shared','lock'],Publication:['integration','publish','autoMerge','push'],'Intake and questions':['intake','authors','ask'],Execution:['keepAwake','holdWhenLocked','mcpServers'],Tracker:['source'],Notifications:['notify'],Board:['board'],Tasks:['tasks']};
const userSample={};
function preferencePage(root,projectName,values,done){
 const project=!!projectName;
 const fields=project?[...schemaSample,
  {key:'integration',label:'Integrate by',choices:['issue','epic'],default:'issue',doc:'Planned · Combine child changes on one branch when integrating by epic.'},
  {key:'publish',label:'Publish via',choices:['merge','merge-request'],default:'merge',doc:'Planned names for local and pr. Applies to future work.'},
  {key:'autoMerge',label:'Auto-merge',type:'boolean',default:false,doc:'Planned · Merge after checks and approvals.'},
  {key:'tasks.nightly-check.at',label:'Daily at',default:'09:00',doc:'nightly-check · Local time, HH:MM.'},
  {key:'tasks.nightly-check.command',label:'Command',default:'swift test'},
  {key:'tasks.nightly-check.worktree',label:'Run in worktree',type:'boolean',default:true}
 ]:schemaSample.filter(f=>f.user);
 const preferenceGroups={};
 for(const [name,keys] of Object.entries(settingSections)){
  const rows=fields.filter(f=>keys.includes(f.key.split('.')[0]));
  if(rows.length)preferenceGroups[name]=rows;
 }
 const names=Object.keys(preferenceGroups);
 function row(f){
  const {key,label,type,doc,choices,optionLabels}=f;
  const value=values[key]??f.default;
  const attrs='name="'+key+'" aria-label="'+esc(label)+'"';
  let control;
  if(choices){
   const items=f.default===null?['',...choices]:choices;
   control='<select '+attrs+'>'+items.map(v=>'<option value="'+v+'" '+(v===(value??'')?'selected':'')+'>'+esc(v?(optionLabels?.[v]||v):'Not set')+'</option>').join('')+'</select>';
  }else if(type==='boolean')control='<input type="checkbox" role="switch" '+attrs+(value?' checked':'')+'>';
  else if(type==='json')control='<textarea rows="10" '+attrs+'>'+esc(JSON.stringify(value,null,2))+'</textarea>';
  else if(type==='integer'||type?.startsWith('number')){
   control='<input type="number" '+attrs+' step="'+(type==='integer'?1:'any')+'" min="'+(f.min??0)+'" '+(f.max!=null?'max="'+f.max+'"':'')+(f.default!=null?' required':'')+' value="'+(value??'')+'">';
  }else control='<input type="text" '+attrs+' value="'+esc(Array.isArray(value)?value.join(', '):value??'')+'" '+(key==='check'?'required':'')+'>';
  return '<label class="pref-row" title="'+key+'"><span>'+label+(doc?'<small>'+esc(doc)+'</small>':'')+'</span>'+control+'</label>';
 }
 const title=project?esc(projectName)+' · Project settings':'Roundhouse settings';
 const form=document.createElement('form');form.className='preferences';form.noValidate=true;
 form.innerHTML='<header class="line">'+icon('settings')+'<strong>'+title+'</strong><label class="search"><input type="search" placeholder="Filter settings" aria-label="Filter settings"></label></header>'+
 '<div class="pref-body"><nav class="pref-nav">'+names.map((name,i)=>'<button type="button" data-page="'+i+'">'+name+'</button>').join('')+'</nav>'+
 '<select aria-label="Settings section" class="pref-pick">'+names.map(n=>'<option>'+n+'</option>').join('')+'</select>'+
 '<div class="pref-content">'+names.map(name=>'<section class="pref-group"><h2>'+name+'</h2>'+preferenceGroups[name].map(row).join('')+'</section>').join('')+'<p hidden>No matching settings</p></div></div>'+
 '<footer class="line"><small>Sample only · '+(project?'Active Runs keep their plan.':'Defaults for projects without their own values.')+'</small><button type="button" class="push" name="cancel">Cancel</button><button type="submit" class="primary">Save</button></footer>';
 root.replaceChildren(form);
 form.elements.cancel.onclick=()=>done(false);
  const search=form.querySelector('input[type=search]'),pick=form.querySelector('.pref-pick'),content=form.querySelector('.pref-content');
 const categories=[...form.querySelectorAll('.pref-group')],links=[...form.querySelectorAll('[data-page]')];
 function display(){
  const q=search.value.trim().toLowerCase();
  categories.forEach((group,i)=>{
   links[i].setAttribute('aria-current',!q&&pick.selectedIndex===i?'true':'false');
   for(const item of group.querySelectorAll('label')){
    const input=item.querySelector('input,select,textarea');
    item.hidden=(input.name==='autoMerge'&&form.elements.publish.value!=='merge-request')||
     !!q&&!`${names[i]} ${input.name} ${item.textContent} ${input.value}`.toLowerCase().includes(q);
   }
   group.hidden=q?!group.querySelector('label:not([hidden])'):pick.selectedIndex!==i;
  });
  content.querySelector('p').hidden=categories.some(g=>!g.hidden);content.scrollTop=0;
 }
 function page(index){search.value='';pick.selectedIndex=index;display()}
 links.forEach((link,i)=>link.onclick=()=>page(i));pick.onchange=()=>page(pick.selectedIndex);
 form.oninput=e=>{e.stopPropagation();if(e.target===search||e.target.name==='publish')display()};
 form.onkeydown=e=>{e.stopPropagation();if(e.key==='Escape'){if(search.value)page(pick.selectedIndex);else done(false)}if(e.key==='Enter'&&e.target===search)e.preventDefault()};
 form.onsubmit=e=>{
  e.preventDefault();const draft={};
  for(const f of fields){
   const el=form.elements[f.key];let v=el.value;el.setCustomValidity('');
   if(f.type==='boolean')v=el.checked;
   else if(f.type==='json'){
    try{v=JSON.parse(v);if(!Array.isArray(v)||!v.every(col=>col?.title&&Array.isArray(col.statuses)))throw Error()}
    catch{el.setCustomValidity('Enter a JSON list of columns with titles and statuses.')}
   }else if(el.type==='number'){
    v=v===''?null:Number(v);if(v!==null&&v<=f.exclusiveMin)el.setCustomValidity('Enter a number greater than zero.');
   }
   if(!el.validity.valid){page(categories.indexOf(el.closest('section')));el.reportValidity();return}
   draft[f.key]=v;
  }
  Object.assign(values,draft);done(true);
 };
 display();
}
