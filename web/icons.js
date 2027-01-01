// Small, local stroke icons; no external fonts, images, emoji or network dependency.
const shapes={
  play:[['path',{d:'M8 5.5v13l11-6.5z',fill:'currentColor',stroke:'none'}]],
  pause:[['path',{d:'M9 5v14M15 5v14','stroke-width':3}]],
  stop:[['rect',{x:6,y:6,width:12,height:12,rx:1,fill:'currentColor',stroke:'none'}]],
  previous:[['path',{d:'M5 5v14M19 5l-11 7 11 7z',fill:'currentColor'}]],
  next:[['path',{d:'M19 5v14M5 5l11 7-11 7z',fill:'currentColor'}]],
  shuffle:[['path',{d:'M3 6h2c5 0 7 12 12 12h4M17 14l4 4-4 4M3 18h2c5 0 7-12 12-12h4M17 2l4 4-4 4'}]],
  repeat:[['path',{d:'m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3'}]],
  repeatOne:[['path',{d:'m17 2 4 4-4 4M3 10V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3M11 10l2-1v6'}]],
  more:[['circle',{cx:5,cy:12,r:1.6,fill:'currentColor',stroke:'none'}],['circle',{cx:12,cy:12,r:1.6,fill:'currentColor',stroke:'none'}],['circle',{cx:19,cy:12,r:1.6,fill:'currentColor',stroke:'none'}]],
  queue:[['path',{d:'M4 5h16M4 10h16M4 15h8M4 20h8M16 14l5 3-5 3z',fill:'none'}]],
  addQueue:[['path',{d:'M4 5h16M4 10h16M4 15h7m5-2v8m-4-4h8'}]],
  nextQueue:[['path',{d:'M4 6h8M4 11h8M4 16h8m5-9v12m-4-4 4 4 4-4'}]],
  up:[['path',{d:'m6 11 6-6 6 6M12 5v14'}]],
  down:[['path',{d:'m6 13 6 6 6-6M12 5v14'}]],
  trash:[['path',{d:'M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5'}]],
  close:[['path',{d:'m6 6 12 12M18 6 6 18'}]],
  left:[['path',{d:'m15 6-6 6 6 6'}]],right:[['path',{d:'m9 6 6 6-6 6'}]],
  hash:[['path',{d:'M5 9h15M4 15h15M11 4 7 20m11-16-4 16'}]],
  volume:[['path',{d:'M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14'}]],
  mute:[['path',{d:'M3 9h4l5-4v14l-5-4H3zM16 9l5 6m0-6-5 6'}]],
  backTen:[['path',{d:'M4 10a8 8 0 1 1 2 8M4 4v6h6'}]],
  forwardTen:[['path',{d:'M20 10a8 8 0 1 0-2 8M20 4v6h-6'}]],
  music:[['path',{d:'M9 18V5l11-2v13M9 8l11-2'}],['ellipse',{cx:6,cy:18,rx:3,ry:2.4}],['ellipse',{cx:17,cy:16,rx:3,ry:2.4}]],
  disc:[['circle',{cx:12,cy:12,r:9}],['circle',{cx:12,cy:12,r:2}],['path',{d:'M7 9a5 5 0 0 1 2-2m6 10a5 5 0 0 0 2-2'}]],
  calendar:[['rect',{x:3,y:5,width:18,height:16,rx:2}],['path',{d:'M7 3v4m10-4v4M3 10h18'}]],
  'message-circle':[['path',{d:'M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.8-4.1A8.5 8.5 0 1 1 21 11.5Z'}]],
  person:[['circle',{cx:12,cy:7,r:4}],['path',{d:'M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2'}]]
};
export function icon(document,name){
  const make=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
  const svg=make('svg');
  for(const [key,value] of Object.entries({viewBox:'0 0 24 24',width:20,height:20,fill:'none',stroke:'currentColor','stroke-width':1.9,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false',class:'mh-svg-icon'}))svg.setAttribute(key,String(value));
  for(const [tag,attrs] of shapes[name]||shapes.music){const node=make(tag);for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));svg.append(node);}
  return svg;
}
export function setIcon(document,button,name,label){
  if(button.dataset.icon!==name){button.dataset.icon=name;button.replaceChildren(icon(document,name));}
  if(label&&button.title!==label){button.title=label;button.setAttribute('aria-label',label);}
}

export function setIconLabel(document,button,name,label){
  const key=name+'|'+label;if(button.dataset.iconLabel===key)return;
  button.dataset.iconLabel=key;const text=document.createElement('span');text.textContent=label;
  button.replaceChildren(...(name?[icon(document,name),text]:[text]));
}
