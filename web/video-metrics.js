export function videoDimensions(width,height){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>16384||height>16384)return null;
  const ratio=width/height;
  return {label:width+' × '+height,aspect:width+' / '+height,ratio:ratio.toFixed(2)+':1'};
}
