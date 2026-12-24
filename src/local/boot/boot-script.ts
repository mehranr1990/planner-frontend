// Inline pre-hydration script: lang/dir/data-theme before first paint, plus the per-document boot id
// (drawer state in history.state is keyed to it). Keep in step with prefs.ts keys.
export const LOCAL_BOOT_SCRIPT = `(function(){
  var d=document.documentElement;
  window.__planexaBootId=Math.random().toString(36).slice(2);
  try{
    var p=null;
    try{p=JSON.parse(localStorage.getItem("planexa.local.prefs")||"null");}catch(e){}
    if(!p){
      var m=document.cookie.match(/(?:^|; )mp-preferences=([^;]*)/);
      if(m){try{p=JSON.parse(decodeURIComponent(m[1]));}catch(e){try{p=JSON.parse(m[1]);}catch(e2){}}}
    }
    var l=p&&p.locale==="en"?"en":"fa";
    d.lang=l;
    d.dir=p&&(p.direction==="ltr"||p.direction==="rtl")?p.direction:(l==="fa"?"rtl":"ltr");
    var t=null;try{t=localStorage.getItem("planexa.local.theme");}catch(e){}
    var dark=t==="dark"||(t!=="light"&&window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches);
    d.setAttribute("data-theme",dark?"dark":"light");
  }catch(e){}
})();`;
