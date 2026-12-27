(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.Valuation=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const key=a=>String(a||'').toLowerCase().replace(/[^a-z0-9]/g,'');
  function estimate(subject,candidates){
    const sqft=Number(subject.squareFootage||subject.sqft);
    if(!Number.isFinite(sqft)||sqft<=0)return {arv:null,comps:[],reason:'Subject square footage unavailable.'};
    const subjectKey=key(subject.formattedAddress||subject.address);
    const seen=new Set();
    const scored=(candidates||[]).map(c=>{
      const addr=c.addr||c.formattedAddress||c.addressLine1;
      const size=Number(c.sqft||c.squareFootage||c.squareFeet);
      const price=Number(c.price);
      const id=key(addr);
      if(!id||id===subjectKey||seen.has(id)||!Number.isFinite(size)||size<=0||!Number.isFinite(price)||price<=0)return null;
      if(subject.propertyType&&c.propertyType&&subject.propertyType!==c.propertyType)return null;
      const sizeDiff=Math.abs(size-sqft)/sqft;
      if(sizeDiff>0.3)return null;
      const beds=Number(c.beds||c.bedrooms),baths=Number(c.baths||c.bathrooms);
      const subjectBeds=Number(subject.beds||subject.bedrooms),subjectBaths=Number(subject.baths||subject.bathrooms);
      if(subjectBeds&&beds&&Math.abs(subjectBeds-beds)>1)return null;
      if(subjectBaths&&baths&&Math.abs(subjectBaths-baths)>1)return null;
      const miles=Number(c.distance);
      if(c.distance!=null&&Number.isFinite(miles)&&miles>5)return null;
      if(c.daysOld!=null&&Number(c.daysOld)>365)return null;
      seen.add(id);
      const correlation=Number(c.correlation);
      let score=100-sizeDiff*100;
      if(Number.isFinite(correlation))score+=correlation*50;
      if(c.distance!=null&&Number.isFinite(miles))score-=miles*5;
      if(c.daysOld!=null&&Number(c.daysOld)>180)score-=15;
      if(subjectBeds&&beds)score-=Math.abs(subjectBeds-beds)*10;
      if(subjectBaths&&baths)score-=Math.abs(subjectBaths-baths)*10;
      return {addr,price,sqft:size,beds:beds||null,baths:baths||null,
        status:c.status||'Not supplied',distance:c.distance??null,daysOld:c.daysOld??null,listedDate:c.listedDate??null,
        priceBasis:'Listing price',adjustedValue:Math.round(price/size*sqft),score};
    }).filter(Boolean).sort((a,b)=>b.score-a.score||a.addr.localeCompare(b.addr));
    const comps=scored.slice(0,3).map(({score,...c})=>c);
    if(comps.length!==3)return {arv:null,comps,reason:`${comps.length} usable comps found; 3 required.`};
    const adjusted=comps.map(c=>c.adjustedValue).sort((a,b)=>a-b);
    return {arv:adjusted[1],low:adjusted[0],high:adjusted[2],...grade(comps,adjusted),comps,method:'Median of 3 size-adjusted listing comparables',
      conditionVerified:false,reason:null};
  }
  // Listing comps can never be better than "fair": asking prices and unknown condition are not proof.
  function grade(comps,adjusted){
    const spread=(adjusted[2]-adjusted[0])/adjusted[1];
    const why=['These are asking prices, not sold prices.','The condition of each comp is unknown.'];
    let weak=false;
    if(spread>0.2){weak=true;why.push(`The three comps disagree by ${Math.round(spread*100)}%.`);}
    if(comps.some(c=>c.distance==null)){weak=true;why.push('Distance is missing for at least one comp.');}
    else if(comps.some(c=>c.distance>1)){weak=true;why.push('At least one comp is more than a mile away.');}
    if(comps.some(c=>c.daysOld==null)){weak=true;why.push('Age is missing for at least one comp.');}
    else if(comps.some(c=>c.daysOld>180)){weak=true;why.push('At least one comp is more than six months old.');}
    return {strength:weak?'weak':'fair',strengthReasons:why};
  }
  /** Low and high value, worked out from the comps for deals saved before ranges existed. */
  function range(v){
    if(v&&v.low>0&&v.high>0)return {low:v.low,high:v.high};
    const a=((v&&v.comps)||[]).map(c=>Number(c.adjustedValue)).filter(n=>n>0);
    return a.length===3?{low:Math.min(...a),high:Math.max(...a)}:null;
  }
  /**
   * Turn a value into a call. meetsTarget(value) says whether the deal works at that resale value.
   * A confirmed value gets a firm DEAL / NO DEAL. An estimate has to hold across its whole range.
   */
  function verdict({value,confirmed,overridden,valuation,meetsTarget}){
    if(confirmed)return meetsTarget(value)?{code:'deal',label:'DEAL',isDeal:true,next:'Based on the value you confirmed.'}:{code:'nodeal',label:'NO DEAL',isDeal:false,next:'Based on the value you confirmed.'};
    if(overridden)return {code:'pending',label:'CONFIRM THE VALUE',isDeal:false,next:'You typed your own value. Check the box under it once sold homes back it up.'};
    const r=range(valuation);
    if(!r)return {code:'pending',label:'NOT ENOUGH INFO',isDeal:false,next:'There are not three usable comps. Enter a value from sold homes and check the box.'};
    if(!meetsTarget(r.high))return {code:'nodeal',label:'NO DEAL',isDeal:false,next:'It misses your target even at the highest comp value.'};
    if(!meetsTarget(r.low))return {code:'pending',label:'TOO CLOSE TO CALL',isDeal:false,next:'It works at the high value but not the low one. Confirm the value with sold homes before you offer.'};
    if(((valuation&&valuation.strength)||'weak')==='weak')return {code:'pending',label:'NOT ENOUGH INFO',isDeal:false,next:'The numbers work, but the comps are weak. Confirm the value with sold homes before you offer.'};
    return {code:'deal',label:'LIKELY DEAL',isDeal:true,next:'It works even at the lowest comp value. Confirm with sold homes before you offer.'};
  }
  return {estimate,range,verdict};
});
