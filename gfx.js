'use strict';
// WebGL2 renderer: physically based shading, baked texture arrays, two shadow maps (city cached, boats live),
// planar water reflections, a wake map for real ripples, and quality tiers that adapt to the device.
const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, stencil: false, powerPreference: 'high-performance' });
const MOBILE = /[?&]mobile/.test(location.search) || matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
const TIERS = [
  { name: 'Low', dpr: 1, refl: 0, shadow: 1024, dyn: 0, range: 90, far: 330, fog: 230, detail: 60, props: 70, trees: 170, wake: 256 },
  { name: 'Medium', dpr: 1.25, refl: .34, shadow: 1024, dyn: 512, range: 110, far: 460, fog: 330, detail: 110, props: 100, trees: 260, wake: 256 },
  { name: 'High', dpr: 1.5, refl: .5, shadow: 2048, dyn: 1024, range: 170, far: 820, fog: 560, detail: 210, props: 170, trees: 480, wake: 512 }];
const Q = Object.assign({ tier: 0, scale: 1 }, TIERS[MOBILE ? 1 : 2]); Q.tier = MOBILE ? 1 : 2; const TEX = MOBILE ? 256 : 512;
// materials: [texture layer, tile size in metres (negative: use mesh uv), normal strength, roughness, specular/clearcoat]
const MAT = { PAINT: 0, WINDOWS: 1, GLOW: 2, BRICK: 3, TILES: 4, LEAF: 5, GLASS: 6, STONE: 7, TEAK: 8, ROPE: 9, FABRIC: 10, GLOSS: 11, BARK: 12, SKIN: 13, PLASTER: 14, WHEEL: 15, FLAT: 16, METAL: 17, DECAL: 18 };
const MATDATA = [[11, 1.5, .3, .55, .04], [1, 1.76, 1, .85, .04], [0, 1, 0, 1, 0], [1, 1.76, 1, .88, .04], [4, 1.2, 1, .7, .04], [10, -1, .5, .7, .03], [0, 1, 0, .05, .08], [6, 2.2, .8, .8, .04], [5, 1, .8, .45, .05], [7, -1, 1, .85, .03], [8, .5, .8, .95, .03], [0, 1, 0, .16, .06], [9, -1, 1, .95, .02], [8, .3, .35, .82, .03], [6, 2.2, .5, .85, .04], [15, -1, .3, .5, .04], [13, 2.5, .8, .9, .03], [11, 1.2, .4, .3, .45], [16, -1, 0, .5, .04]];
const SUN = (() => { const v = [-.74, .5, .45], l = Math.hypot(...v); return v.map(x => x / l); })();
const f3 = v => `vec3(${v.map(x => x.toFixed(4)).join()})`;
const COMMON = `
const vec3 SUN=${f3(SUN)};const vec3 SUNC=vec3(4.3,3.05,1.85);
uniform vec3 uCam;uniform float uFog;
vec3 sky(vec3 d){float y=max(d.y,0.),s=max(dot(d,SUN),0.);float w=.5+.5*dot(d.xz,SUN.xz)/(length(d.xz)*${Math.hypot(SUN[0], SUN[2]).toFixed(4)}+1e-4);
 vec3 h=mix(vec3(.50,.54,.64),vec3(1.05,.70,.42),w*w*w);vec3 c=mix(h,vec3(.085,.19,.44),1.-exp(-y*2.9));float s2=s*s;s2*=s2;return c+vec3(1.1,.62,.3)*(s2*s2*.22);}
vec3 fog(vec3 c,vec3 v,float d){float f=d/uFog;f=1.-exp(-f*f*1.3);vec3 g=sky(vec3(v.x,abs(v.y)*.25+.015*d,v.z)/d);return mix(c,g,f);}
#ifdef REFL
vec4 outc(vec3 c){return vec4(sqrt(c/(1.+c)),1.);}
#else
vec4 outc(vec3 c){c*=.92;c=c*(2.51*c+.03)/(c*(2.43*c+.59)+.14);return vec4(pow(clamp(c,0.,1.),vec3(.4545)),1.);}
#endif
`;
const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
const programs = [];
function program(vs, fs, defs = '') {
  const head = `#version 300 es\n${defs.split(' ').filter(Boolean).map(d => '#define ' + d).join('\n')}\nprecision highp float;precision highp int;precision mediump sampler2DArray;precision mediump sampler2DShadow;\n`, p = gl.createProgram(), a = sh(gl.VERTEX_SHADER, head + COMMON + vs), b = sh(gl.FRAGMENT_SHADER, head + COMMON + fs);
  gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p); const o = { p, a, b, u: null }; programs.push(o); return o; }
function linkAll() { for (const o of programs) { if (o.u) continue; if (!gl.getProgramParameter(o.p, gl.LINK_STATUS)) throw new Error('Shader: ' + (gl.getShaderInfoLog(o.a) || gl.getShaderInfoLog(o.b) || gl.getProgramInfoLog(o.p)));
    o.u = {}; for (let i = 0; i < gl.getProgramParameter(o.p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(o.p, i).name; o.u[n.replace('[0]', '')] = gl.getUniformLocation(o.p, n); }
    gl.useProgram(o.p); const S = { uAlb: 0, uNrm: 1, uSh: 2, uShD: 3, uSdf: 4, uRef: 5, uWake: 6 }; for (const k in S) if (o.u[k]) gl.uniform1i(o.u[k], S[k]); if (o.u.uMat) gl.uniform4fv(o.u.uMat, new Float32Array(MATDATA.flatMap(m => m.slice(0, 4)))); } }
// ================= main surface shader =================
const MESH_VS = `
layout(location=0)in vec4 aP;layout(location=1)in vec4 aN;layout(location=2)in vec4 aC;layout(location=3)in vec2 aU;
uniform mat4 uVP;uniform vec4 uO;uniform vec4 uMat[19];uniform mat4 uS1,uS2;
#ifdef INST
layout(location=4)in vec4 iP;layout(location=5)in vec4 iC;
#else
uniform mat4 uM;uniform vec3 uTint;
#endif
#ifdef SKIN
uniform mat4 uB[11];uniform vec3 uPal[6];
#endif
#ifdef DEPTH
out vec2 vUV;flat out int vMat;
#else
out vec3 vP,vC,vS1,vS2;out vec2 vUV,vU;out float vAO;flat out int vMat;out vec3 vN,vT;flat out vec4 vD;
#endif
void main(){vec3 p=aP.xyz*uO.w,n=aN.xyz;int mt=int(aP.w+.5);vec2 uv=aU*.0078125;
#ifdef SKIN
 float b0=floor(uv.x+.01),b1=floor(uv.y+.01);float w=aN.w*2.;mat4 B=uB[int(b0)]*(1.-w)+uB[int(b1)]*w;p=(B*vec4(p,1.)).xyz;n=mat3(B)*n;
#endif
#ifdef INST
 float cy=cos(iP.w),sy=sin(iP.w);vec3 lp=p*iC.w;vec3 wp=vec3(lp.x*cy-lp.z*sy,lp.y,lp.x*sy+lp.z*cy)+iP.xyz,wn=vec3(n.x*cy-n.z*sy,n.y,n.x*sy+n.z*cy);vec3 tint=iC.rgb;
#ifdef SWAY
 wp.xz+=sin(uO.x*1.3+iP.x+wp.y*.6)*.012*max(lp.y-3.,0.)*vec2(1.,.6);
#endif
#else
 vec3 lp=p;vec3 wp=(uM*vec4(p+uO.xyz,1.)).xyz,wn=mat3(uM)*n;vec3 tint=uTint;
#endif
 gl_Position=uVP*vec4(wp,1.);vMat=mt;vec4 md=uMat[mt];
 vec3 T=abs(n.y)<.97?normalize(vec3(n.z,0.,-n.x)):vec3(1.,0.,0.),Bt=cross(n,T);
 vUV=md.y<0.?uv:vec2(dot(lp,T),dot(lp,Bt))/md.y;
#ifndef DEPTH
 vP=wp;vN=wn;vU=uv;vD=md;
#ifdef INST
 vT=vec3(T.x*cy-T.z*sy,T.y,T.x*sy+T.z*cy);
#else
 vT=mat3(uM)*T;
#endif
#ifdef SKIN
 vC=uPal[int(aC.r*8.+.5)];vAO=.55+.45*aC.g;
#else
 vC=aC.a<.5?aC.rgb*tint:aC.rgb;vAO=aN.w;
#endif
 vC*=vC*(.305306*vC+.682171)+.012523;
 vS1=(uS1*vec4(wp+wn*.2,1.)).xyz;vS2=(uS2*vec4(wp+wn*.07,1.)).xyz;
#endif
}`;
const SHADOW_FN = `
uniform sampler2DShadow uSh,uShD;uniform vec2 uShOn;
float shade(vec3 a,vec3 b){float s=1.;
#ifndef REFL
 vec2 e=abs(a.xy-.5);float k=1.-smoothstep(.43,.5,max(e.x,e.y));if(k>0.){float t=1./uShOn.x;
#ifdef LOWQ
  float r=texture(uSh,a);
#else
  float r=.25*(texture(uSh,a+vec3(-.7,-.3,0.)*t)+texture(uSh,a+vec3(.3,-.7,0.)*t)+texture(uSh,a+vec3(.7,.3,0.)*t)+texture(uSh,a+vec3(-.3,.7,0.)*t));
#endif
  s=mix(1.,r,k);}
 if(uShOn.y>.5){vec2 g=abs(b.xy-.5);if(max(g.x,g.y)<.495)s=min(s,texture(uShD,b));}
#endif
 return s;}`;
const MESH_FS = `
in vec3 vP,vC,vS1,vS2;in vec2 vUV,vU;in float vAO;flat in int vMat;in vec3 vN,vT;flat in vec4 vD;out vec4 o;
uniform sampler2DArray uAlb,uNrm;uniform vec3 uFocus;uniform float uFade,uFlash;
${SHADOW_FN}
float h21(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x);}
float bx(vec2 f,vec4 r,vec2 w){vec2 a=smoothstep(r.xy-w,r.xy+w,f)*(1.-smoothstep(r.zw-w,r.zw+w,f));return a.x*a.y;}
vec3 env(vec3 r){vec3 c=sky(r);float k=smoothstep(.42,.12,r.y);return mix(c,vec3(.13,.085,.065),k*.78);}
void main(){
#ifdef REFL
 if(vP.y<0.)discard;
#endif
 vec3 v=vP-uCam;float D=length(v);vec3 V=-v/D;
#ifdef FADE
 if(uFade>.5){vec3 a=uFocus-uCam;float L=length(a),t=-dot(V,a)/L*D;if(t<L-1.6){float r=length(v-a*t/L);float k=smoothstep(uFade*1.5,uFade*.6,r);
  if(k>0.){vec2 g=mod(floor(gl_FragCoord.xy),4.);float th=fract(dot(g,vec2(.25,.0625))+.5*mod(g.x+g.y,2.));if(th<k*.93)discard;}}}
#endif
 vec4 al=texture(uAlb,vec3(vUV,vD.x));vec3 N=normalize(vN);
 if(vMat==5||vMat==15||vMat==18){
#ifdef A2C
  o.a=1.;
#endif
  if(al.a<.42)discard;}
 if(vMat==2){o=outc(fog(vC*2.6,v,D));return;}
 if(dot(N,V)<0.&&vMat!=5)N=-N;
 vec3 c=vC*al.rgb*2.;float rough=vD.w,ao=vAO,spec=.04,clear=0.;vec3 Ng=N;
#ifndef LOWQ
 vec4 nr=texture(uNrm,vec3(vUV,vD.x));
 {vec2 t=(nr.xy*2.-1.)*vD.z;vec3 T=normalize(vT-N*dot(N,vT)),B=cross(N,T);N=normalize(N+T*t.x+B*t.y);}
 rough=clamp(rough*(.4+1.2*nr.z),.04,1.);ao*=nr.a;
#endif
 vec3 emis=vec3(0.);float refl=0.;
 if(vMat==1||vMat==14){ // canal house wall: recessed sash windows with glass, frames, sills and lintels
  vec2 f=fract(vU),id=floor(vU),fw=fwidth(vU);float k=1.-smoothstep(.3,.75,max(fw.x,fw.y));vec2 w=fw*.6+.001;float r=h21(id+7.3);
  vec4 R=vec4(.19,.13,.81,.80);
  float lint=bx(f,vec4(.15,.80,.85,.865),w)+bx(f,vec4(.16,.095,.84,.13),w);c=mix(c,vec3(.52,.47,.39)*(.7+.6*al.r),clamp(lint,0.,1.)*k);
  float op=bx(f,R,w);
  if(op*k>.004){vec3 T=normalize(vT);
#ifdef LOWQ
   vec2 g=f;
#else
   vec2 g=f-vec2(dot(V,T),V.y)/max(dot(V,Ng),.22)*vec2(.085,.05);
#endif
   float inn=bx(g,R,w);vec2 q=(g-R.xy)/(R.zw-R.xy);vec2 qw=w/(R.zw-R.xy);
   float pane=bx(q,vec4(.07,.045,.93,.955),qw);pane*=1.-bx(q,vec4(.482,0.,.518,1.),qw)*step(D,130.);pane*=1.-bx(q,vec4(0.,.62,1.,.655),qw);pane*=1.-bx(q,vec4(0.,.30,1.,.318),qw)*step(D,70.);
   vec3 fr=vec3(.68,.65,.58)*mix(.62,1.,inn);
   vec3 Ng2=normalize(Ng+(vec3(h21(id),h21(id+3.),h21(id+5.))-.5)*.035);float nv=max(dot(Ng2,V),0.);float F=.07+.93*pow(1.-nv,5.);
   float lit=step(.86,r),cur=step(.45,h21(id+1.7));float side=abs(q.x-.5)*2.;float drape=cur*smoothstep(.45,.62,side+.12*sin(q.x*40.));
   vec3 room=mix(vec3(.022,.02,.022),vec3(.30,.27,.22),drape*.8);room=mix(room,vec3(1.0,.50,.17)*(.5+.6*q.y)*(1.-.55*drape),lit);
   vec3 gl=room+env(reflect(-V,Ng2))*F*1.5;
   vec3 L0=fr*(vec3(.30,.36,.5)+SUNC*max(dot(Ng,SUN),0.)*shade(vS1,vS2)*.32);
   vec3 win=mix(L0*mix(.55,1.,inn),gl,pane*inn);
   vec3 wall=c*(vec3(.36,.43,.60)*(.6+.4*N.y)+vec3(.22,.16,.12)*.35)*ao+c*SUNC*max(dot(N,SUN),0.)*shade(vS1,vS2)*.318;
   o=outc(fog(mix(wall,win,op*k),v,D));return;}
  c=mix(c,c*.72+vec3(.02),(1.-k)*.6);
  c*=mix(.62,1.,smoothstep(0.,3.,vP.y-1.35+al.r));
 }
 if(vMat==3){float wet=smoothstep(.75,.15,vP.y);c=mix(c,c*vec3(.35,.42,.30),wet);rough=mix(rough,.35,wet);}
 if(vMat==6){c=vC;refl=.05+.95*pow(1.-max(dot(N,V),0.),5.);rough=.04;}
 if(vMat==11){refl=.035+.5*pow(1.-max(dot(N,V),0.),5.);rough=.16;}
 if(vMat==17){refl=.45;c*=.5;}
 if(vMat==0||vMat==8)refl=.05*pow(1.-max(dot(N,V),0.),4.)*4.*(1.-rough);
 float nl=dot(N,SUN),s=shade(vS1,vS2);
 if(vMat==5){vec3 tr=c*vec3(1.3,1.25,.5)*max(-dot(V,SUN),0.)*.8;nl=nl*.5+.5;nl*=nl;c=mix(c,c*1.15,al.r);emis+=tr*SUNC*.18*s;spec=.02;}
 nl=max(nl,0.);
 vec3 amb=mix(vec3(.20,.15,.115),vec3(.40,.50,.74),.5+.5*N.y)*ao;
 vec3 Lo=c*(amb+SUNC*nl*s*.318);
#ifndef REFL
 vec3 H=normalize(SUN+V);float nh=max(dot(N,H),0.),a2=rough*rough;a2*=a2;float dn=nh*nh*(a2-1.)+1.;float sp=a2/(12.57*dn*dn*max(dot(H,SUN)*dot(H,SUN),.1)*(rough*.5+.5));Lo+=SUNC*min(sp,12.)*spec*nl*s*4.;
#endif
 if(refl>0.){vec3 r=reflect(-V,N);Lo+=env(r)*refl*ao;}
 Lo=mix(Lo+emis,vec3(1.6),uFlash);
#ifdef A2C
 vec4 oc=outc(fog(Lo,v,D));o=vec4(oc.rgb,vMat==5?clamp((al.a-.42)/max(fwidth(al.a),.0001)+.5,0.,1.):1.);
#else
 o=outc(fog(Lo,v,D));
#endif
}`;
const DEPTH_FS = `in vec2 vUV;flat in int vMat;uniform sampler2DArray uAlb;void main(){if(vMat==5&&texture(uAlb,vec3(vUV,10.)).a<.4)discard;if(vMat==6||vMat==2)discard;}`;
const PLANE_VS = `uniform mat4 uVP,uS1,uS2;uniform float uY;out vec3 vP,vS1,vS2;const vec2 Qd[6]=vec2[6](vec2(-1,-1),vec2(1,-1),vec2(1,1),vec2(-1,-1),vec2(1,1),vec2(-1,1));
void main(){vec2 q=Qd[gl_VertexID]*1900.;vP=vec3(q.x,uY,q.y);gl_Position=uVP*vec4(vP,1.);vS1=(uS1*vec4(vP+vec3(0.,.05,0.),1.)).xyz;vS2=(uS2*vec4(vP+vec3(0.,.03,0.),1.)).xyz;}`;
// streets: quay edge, clinker carriageway, kerb and pavement are laid out from the distance to water and to the houses
const LAND_FS = `in vec3 vP,vS1,vS2;out vec4 o;uniform sampler2D uSdf;uniform sampler2DArray uAlb,uNrm;${SHADOW_FN}
void main(){vec4 sd=texture(uSdf,vP.xz/3000.+.5);float d=(sd.r*255.-128.)/8.;if(d>-.02)discard;d=-d;float h=-(sd.g*255.-128.)/8.;
 vec3 v=vP-uCam;float D=length(v);vec3 V=-v/D;vec2 p=vP.xz;
 float pave=smoothstep(2.55,2.5,h),kerb=smoothstep(2.72,2.68,h)-pave;float yard=smoothstep(30.,38.,d);
 vec4 a=texture(uAlb,vec3(p/1.68,2.)),b=texture(uAlb,vec3(p/1.2,3.));vec3 c=a.rgb*2.*vec3(.235,.135,.105);
 vec4 big=texture(uAlb,vec3(p/23.,6.));c*=.6+.8*big.r;
 c=mix(c,b.rgb*2.*vec3(.20,.19,.18),pave);c=mix(c,vec3(.26,.25,.235),clamp(kerb,0.,1.));
 float strip=smoothstep(.62,.66,d)-smoothstep(2.1,2.16,d);c=mix(c,a.rgb*2.*vec3(.20,.165,.14),strip*(1.-pave));
 c=mix(c,b.rgb*vec3(.26,.25,.24),yard*.8);
 vec3 N=vec3(0.,1.,0.);
#ifndef LOWQ
 if(D<70.){vec4 n1=texture(uNrm,vec3(p/1.68,2.)),n2=texture(uNrm,vec3(p/1.2,3.));vec3 n=mix(n1.xyw,n2.xyw,pave);N=normalize(vec3((n.x*2.-1.)*.8,1.,-(n.y*2.-1.)*.8));c*=mix(1.,n.z,smoothstep(70.,30.,D));}
#endif
 float ao=.45+.55*smoothstep(0.,2.6,h);ao*=.8+.2*smoothstep(0.,6.,h);
 float s=shade(vS1,vS2);vec3 H=normalize(SUN+V);float sp=pow(max(dot(N,H),0.),40.)*.18;
 o=outc(fog(c*(vec3(.40,.50,.74)*ao+SUNC*max(dot(N,SUN),0.)*s*.318)+SUNC*sp*s*.12,v,D));}`;
const WATER_FS = `in vec3 vP,vS1,vS2;out vec4 o;uniform sampler2D uSdf,uRef,uWake;uniform sampler2DArray uAlb,uNrm;uniform float uT,uRefOn;uniform vec2 uRes;uniform vec3 uWk;${SHADOW_FN}
void main(){vec3 v=vP-uCam;float D=length(v);vec3 V=-v/D;vec2 p=vP.xz;float d=(texture(uSdf,p/3000.+.5).r*255.-128.)/8.;
 vec2 n=texture(uNrm,vec3(p/7.3+vec2(uT*.021,uT*.013),12.)).xy-.5;n+=(texture(uNrm,vec3(p.yx/2.9+vec2(-uT*.035,uT*.027),12.)).xy-.5)*.75;
 float open=.45+.55*smoothstep(4.,30.,d);n*=open*.34;
 vec2 wu=(p-uWk.xy)/uWk.z+.5;float foam=0.;if(max(abs(wu.x-.5),abs(wu.y-.5))<.5){vec4 w=texture(uWake,wu);n+=(w.xy-.502)*1.5*w.a;foam=w.b;}
 n/=1.+D*.012;vec3 N=normalize(vec3(n.x,1.,n.y));float nv=max(dot(N,V),.02);float F=.02+.98*pow(1.-nv,5.);F=clamp(F*1.15+.03,0.,.96);
 float s=shade(vS1,vS2);vec3 R=reflect(-V,N);R.y=abs(R.y);vec3 r;
 if(uRefOn>.5){vec2 uv=gl_FragCoord.xy/uRes+n*vec2(.30,.62)/(1.+D*.004);r=texture(uRef,clamp(uv,.003,.997)).rgb;r*=r;r=r/(1.003-r);}
 else{r=sky(R);vec2 q=normalize(R.xz+1e-4);float e=R.y/length(R.xz),bank=0.,wall=1.35;float t=7.;for(int i=0;i<4;i++){float q1=(texture(uSdf,(p+q*t)/3000.+.5).r*255.-128.)/8.;if(q1<-3.){bank=smoothstep(14.5/t+.04,14.5/t-.04,e);break;}t*=1.75;}r=mix(r,vec3(.17,.105,.075)*(.6+.5*max(dot(-q,SUN.xz),0.)),bank);}
 vec3 deep=vec3(.030,.042,.022)*(.55+.45*smoothstep(0.,4.,d));deep+=vec3(.05,.055,.02)*s*max(SUN.y,0.)*(.5+n.x*2.);
 vec3 c=mix(deep,r,F);
 vec3 H=normalize(SUN+V);float nh=max(dot(N,H),0.);c+=SUNC*pow(nh,420.)*2.2*s*smoothstep(0.,.1,F);
 float ft=texture(uAlb,vec3(p/4.3,14.)).r*.55+texture(uAlb,vec3(p.yx/1.37+.3,14.)).r*.4+texture(uAlb,vec3(p/11.,14.)).r*.17;float fo=smoothstep(1.-foam*1.15,1.25-foam*.8,ft)*step(.01,foam);fo=max(fo,(1.-smoothstep(.05,.45,d+ft*.35))*.28);
 c=mix(c,vec3(.62,.64,.62)*(vec3(.40,.48,.66)+SUNC*.3*s*SUN.y),clamp(fo,0.,1.)*.85);
 o=outc(fog(c,v,D));}`;
const pSky = program(`out vec2 q;void main(){q=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;gl_Position=vec4(q,1.,1.);}`, `in vec2 q;out vec4 o;uniform vec3 uF,uR,uU;uniform float uT;uniform sampler2DArray uAlb;
vec3 cl(vec3 d,vec3 c){if(d.y<.015)return c;vec2 p=d.xz/(d.y+.16);float s=max(dot(d,SUN),0.);float n=texture(uAlb,vec3(p*.09+uT*.0006,6.)).a*.62+texture(uAlb,vec3(p*vec2(.21,.27)-uT*.0009,6.)).a*.38;float m=smoothstep(.50,.72,n)*smoothstep(.015,.14,d.y);float th=smoothstep(.5,.85,n);
 vec3 k=mix(vec3(1.05,.86,.72),vec3(.52,.50,.58),th);k+=vec3(1.1,.62,.3)*pow(s,5.)*(1.-th)*.7;return mix(c,k,m*.86);}
void main(){vec3 d=normalize(uF+uR*q.x+uU*q.y);d.y=abs(d.y);vec3 c=cl(d,sky(d));float s=dot(d,SUN);c+=vec3(9.,6.,3.4)*smoothstep(.99955,.9998,s);o=outc(c);}`);
const pSkyR = program(`out vec2 q;void main(){q=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;gl_Position=vec4(q,1.,1.);}`, `in vec2 q;out vec4 o;uniform vec3 uF,uR,uU;uniform float uT;uniform sampler2DArray uAlb;
void main(){vec3 d=normalize(uF+uR*q.x+uU*q.y);d.y=abs(d.y);vec3 c=sky(d);if(d.y>.015){vec2 p=d.xz/(d.y+.16);float n=texture(uAlb,vec3(p*.09+uT*.0006,6.)).a*.62+texture(uAlb,vec3(p*vec2(.21,.27)-uT*.0009,6.)).a*.38;c=mix(c,vec3(.9,.76,.68),smoothstep(.5,.72,n)*smoothstep(.015,.14,d.y)*.8);}o=outc(c);}`, 'REFL');
const LQ = MOBILE ? ' LOWQ' : '';
const P = { stat: program(MESH_VS, MESH_FS, 'FADE' + LQ), inst: program(MESH_VS, MESH_FS, 'INST FADE' + LQ), tree: program(MESH_VS, MESH_FS, 'INST SWAY A2C FADE' + LQ), skin: program(MESH_VS, MESH_FS, 'SKIN' + LQ),
  statR: program(MESH_VS, MESH_FS, 'REFL LOWQ'), instR: program(MESH_VS, MESH_FS, 'INST REFL LOWQ'), statD: program(MESH_VS, DEPTH_FS, 'DEPTH'), instD: program(MESH_VS, DEPTH_FS, 'INST DEPTH'), skinD: program(MESH_VS, DEPTH_FS, 'SKIN DEPTH'),
  land: program(PLANE_VS, LAND_FS, LQ), water: program(PLANE_VS, WATER_FS, LQ) };
const pPart = program(`layout(location=0)in vec4 aP;layout(location=1)in vec4 aC;uniform mat4 uVP;uniform vec3 uR,uU;out vec2 q;out vec4 vC;
const vec2 Qd[4]=vec2[4](vec2(-1,-1),vec2(1,-1),vec2(-1,1),vec2(1,1));void main(){q=Qd[gl_VertexID];vC=aC;gl_Position=uVP*vec4(aP.xyz+(uR*q.x+uU*q.y)*aP.w,1.);}`, `in vec2 q;in vec4 vC;out vec4 o;void main(){float r=dot(q,q);if(r>1.)discard;float a=1.-r;o=vC*a*a;}`);
// wake map: rg = surface tilt, b = foam. Sprites: a>0 foam puff, a<0 ripple ring
const pWake = program(`layout(location=0)in vec4 aP;layout(location=1)in vec4 aC;uniform vec3 uWk;out vec2 q;out vec4 vC;const vec2 Qd[4]=vec2[4](vec2(-1,-1),vec2(1,-1),vec2(-1,1),vec2(1,1));
void main(){q=Qd[gl_VertexID];vC=aC;gl_Position=vec4((aP.xz+q*aP.w-uWk.xy)/uWk.z*2.,0.,1.);}`, `in vec2 q;in vec4 vC;out vec4 o;void main(){float r=length(q);if(r>1.)discard;float k=sin(r*9.42)*(1.-r)*vC.g;float f=(1.-r*r);o=vec4(.502+q/max(r,.01)*k*.5,f*vC.b,clamp(max(abs(k)*2.,f*vC.b),0.,1.));}`);
// ================= baked, tileable textures =================
const BAKE_FS = `in vec2 q;layout(location=0)out vec4 A;layout(location=1)out vec4 B;uniform int uL;
float hh(vec2 p){p=fract(p*vec2(.1031,.1130));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x);}
float pn(vec2 x,float p){vec2 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);vec2 a=mod(i,p),b=mod(i+1.,p);return mix(mix(hh(a),hh(vec2(b.x,a.y)),f.x),mix(hh(vec2(a.x,b.y)),hh(b),f.x),f.y);}
float fb(vec2 u,float p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*pn(u*p,p);p*=2.;a*=.5;}return s/.97;}
float edge(vec2 f,vec2 sz,float j){vec2 e=min(f,1.-f)*sz;return smoothstep(0.,j,min(e.x,e.y));}
// height in x, tone in y, extra in z
vec3 S(vec2 u){float n=fb(u,8.);
 if(uL==1){vec2 b=u*vec2(8.,28.);float r=floor(b.y);b.x+=.5*mod(r,2.);vec2 id=vec2(mod(floor(b.x),8.),r);float e=edge(fract(b),vec2(1.,.29),.055);float t=hh(id+2.);return vec3(e*(.75+.25*hh(id+9.))+n*.25,mix(1.25,.62+.62*t+(n-.5)*.35,e),e);}
 if(uL==2){vec2 g=u*16.,i=floor(g),f=fract(g);float k=mod(i.x-i.y,4.);vec2 s,id;if(k<.5){s=vec2(f.x*.5,f.y);id=i;}else if(k<1.5){s=vec2(.5+f.x*.5,f.y);id=i-vec2(1,0);}else if(k<2.5){s=vec2(.5+f.y*.5,f.x);id=i-vec2(0,1)+40.;}else{s=vec2(f.y*.5,f.x);id=i+40.;}id=mod(id,16.)+floor(id/40.)*40.;float e=edge(s,vec2(2.,1.),.13);float t=hh(id+5.);return vec3(e*(.7+.3*t)+n*.25,mix(.42,.72+.55*t+(n-.5)*.4,e),e);}
 if(uL==3){vec2 b=u*4.;float r=floor(b.y);b.x+=.5*mod(r,2.);vec2 id=vec2(mod(floor(b.x),4.),r);float e=edge(fract(b),vec2(1.),.03);return vec3(e*(.85+.15*hh(id))+n*.12,mix(.45,.82+.3*hh(id+3.)+(n-.5)*.35,e),e);}
 if(uL==4){vec2 b=u*vec2(6.,4.);float r=floor(b.y);vec2 id=vec2(floor(b.x),r),f=fract(b);float w=.5+.5*cos((f.x-.35)*6.283);float st=1.-f.y;return vec3(w*.75+st*.5+n*.08,(.72+.5*hh(id))*(.55+.45*smoothstep(0.,.12,f.y))*(.7+.3*w)+(n-.5)*.3,1.);}
 if(uL==5){vec2 b=u*vec2(1.,8.);float r=floor(b.y);float e=smoothstep(0.,.06,min(fract(b.y),1.-fract(b.y)));float g=pn(vec2(u.x*6.+r*3.,u.y*96.),96.)*.6+pn(vec2(u.x*24.,u.y*192.+r),192.)*.4;return vec3(e*.8+g*.12,mix(.12,.75+.28*hh(vec2(r,4.))+(g-.5)*.55,e),e);}
 if(uL==6){return vec3(n*.6+pn(u*96.,96.)*.12,.72+.56*n+(pn(u*128.,128.)-.5)*.12,1.);}
 if(uL==7){float s=fract(u.x*8.+u.y*3.);float w=sin(s*3.1416);return vec3(w,(.55+.5*w)*(.85+.3*pn(vec2(u.x*32.+u.y*96.,u.y*32.),32.)),1.);}
 if(uL==8){vec2 b=u*96.;float w=.5+.5*sin(b.x*6.283)*sin(b.y*6.283);return vec3(w*.4+n*.9,.86+.18*w*.5+(n-.5)*.22,1.);}
 if(uL==9){float k=abs(fract(u.y*9.+n*1.3+.35*sin(u.x*12.566))-.5)*2.;return vec3(k*.9+n*.3,.55+.6*k*.8+(n-.5)*.4,1.);}
 if(uL==11){return vec3(n*.12,.97+(n-.5)*.12,1.);}
 if(uL==12){return vec3(fb(u,5.)*1.2+fb(u.yx+.37,11.)*.45,1.,1.);}
 if(uL==13){return vec3(n*.5+pn(u*200.,200.)*.35,.7+.6*n,1.);}
 return vec3(.5,1.,1.);}
void main(){vec2 u=q;vec3 s=S(u);float e=1./512.;float k=uL==12?6.:uL==1||uL==2?5.:uL==3?4.:uL==4?7.:uL==7?9.:uL==9?9.:uL==8?2.5:3.;
 vec2 n=vec2(s.x-S(u+vec2(e,0.)).x,s.x-S(u+vec2(0.,e)).x)*k*(uL==7||uL==4?1.4:1.);n=clamp(n,-1.,1.);
 vec3 c=vec3(s.y*.5);float a=1.,ro=.5,ao=mix(.55,1.,smoothstep(.0,.8,s.z));
 if(uL==0)c=vec3(.5);
 if(uL==1){float t=fb(u+.2,3.);c*=mix(vec3(1.06,.97,.92),vec3(.95,1.,1.04),t);}
 if(uL==6)a=fb(u*1.+.13,4.);
 if(uL==14){vec2 b=u*14.;float m=1.;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 i=floor(b)+vec2(x,y),w=mod(i,14.);m=min(m,length(i+vec2(hh(w),hh(w+7.))-b));}c=vec3(clamp(m*.75+fb(u,6.)*.55-.12,0.,1.));}
 if(uL==10){a=0.;c=vec3(.4);for(int i=0;i<70;i++){float f=float(i);vec2 p=vec2(hh(vec2(f,1.3)),hh(vec2(f,7.9)));vec2 w=(p-.5);if(length(w)>.44)p=.5+w*.8;float an=hh(vec2(f,3.1))*6.283;vec2 d=u-p;d=mat2(cos(an),-sin(an),sin(an),cos(an))*d;float sz=.052+.03*hh(vec2(f,5.));float l=1.-length(d/vec2(sz,sz*.52));if(l>0.){a=max(a,smoothstep(0.,.18,l));if(l>.05){float vein=smoothstep(.0,.004,abs(d.y));c=vec3(.32+.36*hh(vec2(f,9.)))*mix(1.25,1.,vein)*(.8+.4*l);n=d/sz*.8;}}}}
 if(uL==15){vec2 d=(u-.5)*2.;float r=length(d),t=atan(d.y,d.x);a=max(step(.86,r)*step(r,.99),step(r,.12));float sp=abs(fract(t/6.2832*14.)-.5)/14.*6.2832*r;a=max(a,step(sp,.018)*step(r,.9));c=vec3(r>.86?.12:.55);n=vec2(0.);}
 if(uL==5)ro=.45+.2*s.y;if(uL==3||uL==2)ro=.45+.15*s.y;
 A=vec4(c,a);B=vec4(n*.5+.5,ro,ao);}`;
let albTex, nrmTex; const LAYERS = 17;
// lettering atlas: eight rows of text, one per eighth of the layer
const WORDS = ['POLITIE', 'TOEZICHT', 'AMSTERDAM', '✕✕✕', 'ORANJE', '100% ELEKTRISCH', 'HANDHAVING', 'OPSTAPPEN', 'LELIEGRACHT', 'RONDVAART'];
function lettering() { const c = document.createElement('canvas'); c.width = c.height = TEX; const g = c.getContext('2d', { willReadFrequently: true }), h = TEX / WORDS.length; g.fillStyle = '#808080'; g.textBaseline = 'middle'; WORDS.forEach((w, i) => { g.font = `700 ${h * .86}px Arial, sans-serif`; const k = (TEX - 8) / g.measureText(w).width; g.setTransform(k, 0, 0, 1, 4, (i + .54) * h); g.fillText(w, 0, 0); }); const d = g.getImageData(0, 0, TEX, TEX).data; for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 128; return new Uint8Array(d.buffer); }
function bakeTextures() {
  const p = program(`out vec2 q;void main(){q=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(q*2.-1.,0.,1.);}`, BAKE_FS); linkAll(); const lv = Math.log2(TEX) + 1, an = gl.getExtension('EXT_texture_filter_anisotropic');
  const mk = () => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, lv, gl.RGBA8, TEX, TEX, LAYERS); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR); if (an) gl.texParameterf(gl.TEXTURE_2D_ARRAY, an.TEXTURE_MAX_ANISOTROPY_EXT, MOBILE ? 2 : 6); return t; };
  gl.activeTexture(gl.TEXTURE7); albTex = mk(); nrmTex = mk(); const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, TEX, TEX); gl.useProgram(p.p); gl.bindVertexArray(emptyVao); gl.disable(gl.DEPTH_TEST);
  for (let l = 0; l < LAYERS - 1; l++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, albTex, 0, l); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, nrmTex, 0, l); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); gl.uniform1i(p.u.uL, l); gl.drawArrays(gl.TRIANGLES, 0, 3); }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.bindTexture(gl.TEXTURE_2D_ARRAY, albTex); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 16, TEX, TEX, 1, gl.RGBA, gl.UNSIGNED_BYTE, lettering()); gl.bindTexture(gl.TEXTURE_2D_ARRAY, nrmTex); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 16, TEX, TEX, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(TEX * TEX * 4).map((_, i) => i % 4 === 3 ? 255 : 128)); for (const [u, t] of [[0, albTex], [1, nrmTex]]) { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); } }
// ================= geometry builder: 20 byte quantised vertices, indexed =================
class Mesh {
  constructor(ox = 0, oz = 0, prec = 200, cap = 600) { this.o = [ox, 0, oz]; this.prec = prec; this.n = this.ni = 0; this.cap = 0; this.icap = 0; this.grow(cap); this.growI(cap * 2); this.lo = [1e9, 1e9, 1e9]; this.hi = [-1e9, -1e9, -1e9]; this.ao = 1; this.tint = false; this.M = null; this.det = false; this.near = []; }
  grow(c) { const b = new ArrayBuffer(c * 20), o = this.u8; this.s16 = new Int16Array(b); this.s8 = new Int8Array(b); this.u8 = new Uint8Array(b); if (o) this.u8.set(o.subarray(0, this.n * 20)); this.cap = c; }
  growI(c) { const o = this.idx; this.idx = new Uint32Array(c); if (o) this.idx.set(o.subarray(0, this.ni)); this.icap = c; }
  v(x, y, z, nx, ny, nz, c, m = 0, u = 0, w = 0) {
    const M = this.M; if (M) { const X = x, Y = y, Z = z; x = M[0] * X + M[4] * Y + M[8] * Z + M[12]; y = M[1] * X + M[5] * Y + M[9] * Z + M[13]; z = M[2] * X + M[6] * Y + M[10] * Z + M[14]; const A = nx, B = ny, C = nz; nx = M[0] * A + M[4] * B + M[8] * C; ny = M[1] * A + M[5] * B + M[9] * C; nz = M[2] * A + M[6] * B + M[10] * C; }
    if (this.n >= this.cap) this.grow(this.cap * 2); const i = this.n++, h = i * 10, b = i * 20, p = this.prec, L = 127 / (Math.hypot(nx, ny, nz) || 1), s = this.s16, a = this.s8, d = this.u8;
    s[h] = (x - this.o[0]) * p; s[h + 1] = y * p; s[h + 2] = (z - this.o[2]) * p; s[h + 3] = m; a[b + 8] = nx * L; a[b + 9] = ny * L; a[b + 10] = nz * L; a[b + 11] = this.ao * 127; d[b + 12] = c >> 16; d[b + 13] = c >> 8 & 255; d[b + 14] = c & 255; d[b + 15] = this.tint ? 0 : 255; s[h + 8] = u * 128; s[h + 9] = w * 128;
    const l = this.lo, g = this.hi; if (x < l[0]) l[0] = x; if (x > g[0]) g[0] = x; if (y < l[1]) l[1] = y; if (y > g[1]) g[1] = y; if (z < l[2]) l[2] = z; if (z > g[2]) g[2] = z; return i; }
  t(a, b, c) { if (this.det) { this.near.push(a, b, c); return; } if (this.ni + 3 > this.icap) this.growI(this.icap * 2); const I = this.idx; I[this.ni++] = a; I[this.ni++] = b; I[this.ni++] = c; }
  quad(a, b, c, d, n, col, m = 0, u0 = 0, v0 = 0, u1 = 1, v1 = 1) { const i = this.v(a[0], a[1], a[2], n[0], n[1], n[2], col, m, u0, v0); this.v(b[0], b[1], b[2], n[0], n[1], n[2], col, m, u1, v0); this.v(c[0], c[1], c[2], n[0], n[1], n[2], col, m, u1, v1); this.v(d[0], d[1], d[2], n[0], n[1], n[2], col, m, u0, v1); this.t(i, i + 1, i + 2); this.t(i, i + 2, i + 3); }
  tri(a, b, c, n, col, m = 0) { const i = this.v(a[0], a[1], a[2], n[0], n[1], n[2], col, m); this.v(b[0], b[1], b[2], n[0], n[1], n[2], col, m); this.v(c[0], c[1], c[2], n[0], n[1], n[2], col, m); this.t(i, i + 1, i + 2); }
  // box centred at x,z with base y
  box(x, y, z, L, H, W, col, m = 0, yaw = 0, taper = 1, bottom = false) { const c = Math.cos(yaw), s = Math.sin(yaw), l = L / 2, w = W / 2, P = (a, h, b) => { const t = h ? taper : 1; a *= t; b *= t; return [x + a * c - b * s, y + h, z + a * s + b * c]; }, N = (a, b) => [a * c - b * s, 0, a * s + b * c];
    this.quad(P(l, 0, -w), P(l, 0, w), P(l, H, w), P(l, H, -w), N(1, 0), col, m); this.quad(P(-l, 0, w), P(-l, 0, -w), P(-l, H, -w), P(-l, H, w), N(-1, 0), col, m); this.quad(P(-l, 0, w), P(l, 0, w), P(l, H, w), P(-l, H, w), N(0, 1), col, m); this.quad(P(l, 0, -w), P(-l, 0, -w), P(-l, H, -w), P(l, H, -w), N(0, -1), col, m);
    this.quad(P(-l, H, -w), P(-l, H, w), P(l, H, w), P(l, H, -w), [0, 1, 0], col, m); if (bottom) this.quad(P(-l, 0, w), P(-l, 0, -w), P(l, 0, -w), P(l, 0, w), [0, -1, 0], col, m); }
  // bevelled prism over a convex outline [[x,z]...]; rounded top edge. Used for cushions, tables, decks, cars
  slab(pts, y0, y1, bev, col, m = 0, topCol = col, topMat = m) { const n = pts.length; let cx = 0, cz = 0; for (const p of pts) cx += p[0] / n, cz += p[1] / n; const y = typeof y1 === 'function' ? y1 : () => y1, y_ = typeof y0 === 'function' ? y0 : () => y0, N = pts.map((p, i) => { const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n]; let x = (b[1] - a[1]), z = -(b[0] - a[0]); if (x * (p[0] - cx) + z * (p[1] - cz) < 0) x = -x, z = -z; const l = Math.hypot(x, z) || 1; return [x / l, z / l]; });
    const ring = (o, h, ny, c, mt) => pts.map((p, i) => this.v(p[0] - N[i][0] * o, h(p[0], p[1]), p[1] - N[i][1] * o, N[i][0], ny, N[i][1], c, mt)), A = ring(0, y_, 0, col, m), B = ring(0, (a, b) => y(a, b) - bev, .25, col, m), C = ring(bev * .35, (a, b) => y(a, b) - bev * .3, .9, col, m), D = ring(bev, y, 6, topCol, topMat);
    for (const [p, q] of [[A, B], [B, C], [C, D]]) for (let i = 0; i < n; i++) { const j = (i + 1) % n; this.t(p[i], p[j], q[j]); this.t(p[i], q[j], q[i]); } const k = this.v(cx, y(cx, cz), cz, 0, 1, 0, topCol, topMat); for (let i = 0; i < n; i++) this.t(k, D[i], D[(i + 1) % n]); }
  rbox(x, y, z, L, H, W, bev, col, m = 0, yaw = 0) { const c = Math.cos(yaw), s = Math.sin(yaw), l = L / 2, w = W / 2, k = Math.min(bev, l * .6, w * .6), P = (a, b) => [x + a * c - b * s, z + a * s + b * c]; this.slab([P(-l + k, -w), P(l - k, -w), P(l, -w + k), P(l, w - k), P(l - k, w), P(-l + k, w), P(-l, w - k), P(-l, -w + k)], y, y + H, Math.min(bev, H * .45), col, m); }
  // smooth surface over a grid of points G[i][j]; normals from neighbours
  grid(G, col, m = 0, o = {}) { const I = G.length, J = G[0].length, cl = o.closed, base = this.n, uv = o.uv || ((i, j) => [i, j]), fl = o.flip ? -1 : 1;
    for (let i = 0; i < I; i++) for (let j = 0; j < J; j++) { const a = G[Math.max(0, i - 1)][j], b = G[Math.min(I - 1, i + 1)][j], c = G[i][cl ? (j + J - 1) % (cl === 2 ? J : J - 1 || 1) : Math.max(0, j - 1)], d = G[i][cl ? (j + 1) % (cl === 2 ? J : J - 1 || 1) : Math.min(J - 1, j + 1)]; let n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [d[0] - c[0], d[1] - c[1], d[2] - c[2]]); if (Math.hypot(...n) < 1e-9) n = o.pole ? o.pole(i) : [0, 1, 0]; n = nrm(n); const q = uv(i, j), p = G[i][j]; this.v(p[0], p[1], p[2], n[0] * fl, n[1] * fl, n[2] * fl, typeof col === 'function' ? col(i, j) : col, m, q[0], q[1]); }
    for (let i = 0; i < I - 1; i++) for (let j = 0; j < J - 1; j++) { const a = base + i * J + j; this.t(a, a + J, a + J + 1); this.t(a, a + J + 1, a + 1); } }
  // tube along a path
  tube(path, r, col, m = 0, k = 7, rep = 1) { const G = []; let L = 0; const U = []; for (let i = 0; i < path.length; i++) { const p = path[i], a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)], t = nrm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]); if (i) L += Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]); U.push(L); let s = cross(t, Math.abs(t[1]) > .95 ? [1, 0, 0] : [0, 1, 0]); s = nrm(s); const u = cross(s, t), q = typeof r === 'function' ? r(i / (path.length - 1)) : r, R = []; for (let j = 0; j <= k; j++) { const g = j / k * 6.2832; R.push([p[0] + (s[0] * Math.cos(g) + u[0] * Math.sin(g)) * q, p[1] + (s[1] * Math.cos(g) + u[1] * Math.sin(g)) * q, p[2] + (s[2] * Math.cos(g) + u[2] * Math.sin(g)) * q]); } G.push(R); }
    this.grid(G, col, m, { closed: 1, uv: (i, j) => [U[i] * rep, j / k], flip: true }); }
  cyl(x, y, z, r0, r1, H, col, m = 0, k = 10, cap = true) { const a = this.n, s = (r0 - r1) / (H || 1); for (let i = 0; i <= k; i++) { const g = i / k * 6.2832, c = Math.cos(g), q = Math.sin(g); this.v(x + c * r0, y, z + q * r0, c, s, q, col, m, i / k * 2, 0); this.v(x + c * r1, y + H, z + q * r1, c, s, q, col, m, i / k * 2, H); } for (let i = 0; i < k; i++) { const b = a + i * 2; this.t(b, b + 1, b + 3); this.t(b, b + 3, b + 2); }
    if (cap && r1 > .001) { const c = this.v(x, y + H, z, 0, 1, 0, col, m); for (let i = 0; i <= k; i++) { const g = i / k * 6.2832; this.v(x + Math.cos(g) * r1, y + H, z + Math.sin(g) * r1, 0, 1, 0, col, m); } for (let i = 0; i < k; i++) this.t(c, c + 2 + i, c + 1 + i); } }
  ball(x, y, z, rx, ry, rz, col, m = 0, k = 10, R = 6) { const a = this.n; for (let i = 0; i <= R; i++) for (let j = 0; j <= k; j++) { const t = i / R * Math.PI, p = j / k * 6.2832, X = Math.sin(t) * Math.cos(p), Y = Math.cos(t), Z = Math.sin(t) * Math.sin(p); this.v(x + X * rx, y + Y * ry, z + Z * rz, X / rx, Y / ry, Z / rz, col, m); } for (let i = 0; i < R; i++) for (let j = 0; j < k; j++) { const b = a + i * (k + 1) + j; if (i) this.t(b, b + 1, b + k + 2); if (i < R - 1) this.t(b, b + k + 2, b + k + 1); } }
  torus(x, y, z, Rr, r, col, m = 0, k = 20, axis = 'y') { const P = []; for (let i = 0; i <= k; i++) { const g = i / k * 6.2832, a = Math.cos(g) * Rr, b = Math.sin(g) * Rr; P.push(axis === 'y' ? [x + a, y, z + b] : axis === 'x' ? [x, y + a, z + b] : [x + a, y + b, z]); } this.tube(P, r, typeof col === 'function' ? (i, j) => col(i / k) : col, m, 6); }
  build(base) { if (!this.ni) return null; if (this.near.length) { base = this.ni; this.det = false; while (this.ni + this.near.length > this.icap) this.growI(this.icap * 2); this.idx.set(this.near, this.ni); this.ni += this.near.length; this.near = null; } const g = { n: this.ni, base: base === undefined ? this.ni : base, o: new Float32Array([...this.o, 1 / this.prec]), lo: this.lo, hi: this.hi, bytes: this.n * 20 + this.ni * 2 }; g.vao = gl.createVertexArray(); gl.bindVertexArray(g.vao); g.vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, g.vb); gl.bufferData(gl.ARRAY_BUFFER, this.u8.subarray(0, this.n * 20), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.SHORT, false, 20, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.BYTE, true, 20, 8); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 20, 12); gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.SHORT, false, 20, 16);
    const wide = this.n > 65535, I = wide ? this.idx.subarray(0, this.ni) : new Uint16Array(this.idx.subarray(0, this.ni)); g.t = wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT; g.ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, I, gl.STATIC_DRAW); gl.bindVertexArray(null); this.u8 = this.s16 = this.s8 = this.idx = null; g.free = () => { gl.deleteVertexArray(g.vao); gl.deleteBuffer(g.vb); gl.deleteBuffer(g.ib); }; return g; }
}
const freeMesh = g => { gl.deleteVertexArray(g.vao); gl.deleteBuffer(g.vb); gl.deleteBuffer(g.ib); };
// instanced batch: x y z yaw | r g b scale
class Batch { constructor(mesh, cap = 64) { this.mesh = mesh; this.n = 0; this.data = new Float32Array(cap * 8); this.buf = gl.createBuffer(); this.dirty = true; gl.bindVertexArray(mesh.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW); for (const l of [4, 5]) { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.FLOAT, false, 32, (l - 4) * 16); gl.vertexAttribDivisor(l, 1); } gl.bindVertexArray(null); this.size = this.data.byteLength; }
  add(a, i) { if ((this.n + 1) * 8 > this.data.length) { const d = new Float32Array(this.data.length * 2); d.set(this.data); this.data = d; } const o = this.n++ * 8, d = this.data; for (let k = 0; k < 8; k++) d[o + k] = a[i + k]; }
  put(x, y, z, yaw, r, g, b, s) { if ((this.n + 1) * 8 > this.data.length) { const d = new Float32Array(this.data.length * 2); d.set(this.data); this.data = d; } this.data.set([x, y, z, yaw, r, g, b, s], this.n++ * 8); }
  upload() { if (!this.n) return; gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); if (this.data.byteLength > this.size) { gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW); this.size = this.data.byteLength; } else gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.n * 8); } }
// ================= maths =================
const mul = (a, b, o = new Float32Array(16)) => { for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
const IDENT = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const nrm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function pose(x, y, z, a, p = 0, r = 0, s = 1) { const ca = Math.cos(a), sa = Math.sin(a), cp = Math.cos(p), sp = Math.sin(p), cr = Math.cos(r), sr = Math.sin(r);
  const f = [ca * cp, sp, sa * cp], u0 = [-ca * sp, cp, -sa * sp], q = [-sa, 0, ca], u = u0.map((v, i) => v * cr + q[i] * sr), w = q.map((v, i) => v * cr - u0[i] * sr);
  return new Float32Array([f[0] * s, f[1] * s, f[2] * s, 0, u[0] * s, u[1] * s, u[2] * s, 0, w[0] * s, w[1] * s, w[2] * s, 0, x, y, z, 1]); }
const view = { cam: [0, 10, 0], f: [1, 0, 0], r: [0, 0, 1], u: [0, 1, 0], th: .6, aspect: 1, vp: new Float32Array(16), focus: [0, 0, 0], fade: 3.6 };
function visible(vp, lo, hi) { for (let p = 0; p < 5; p++) { const ax = p >> 1, s = p & 1 ? -1 : 1, A = vp[3] + s * vp[ax], B = vp[7] + s * vp[4 + ax], C = vp[11] + s * vp[8 + ax], D = vp[15] + s * vp[12 + ax]; if (A * (A > 0 ? hi[0] : lo[0]) + B * (B > 0 ? hi[1] : lo[1]) + C * (C > 0 ? hi[2] : lo[2]) + D < 0) return false; } return true; }
function lookAt(cam, target, fov) { const f = nrm([target[0] - cam[0], target[1] - cam[1], target[2] - cam[2]]), r = nrm(cross(f, [0, 1, 0])), u = cross(r, f), th = Math.tan(fov / 2) * (view.aspect < 1 ? 1.35 : 1), n = .25, F = 1700, d = a => -(a[0] * cam[0] + a[1] * cam[1] + a[2] * cam[2]); Object.assign(view, { cam, f, r, u, th });
  mul([1 / (th * view.aspect), 0, 0, 0, 0, 1 / th, 0, 0, 0, 0, (F + n) / (n - F), -1, 0, 0, 2 * F * n / (n - F), 0], [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, d(r), d(u), -d(f), 1], view.vp); }
// ================= targets =================
const tex2 = (unit, w, h, ifmt, fmt, type, data, filt = gl.LINEAR) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filt], [gl.TEXTURE_MAG_FILTER, filt], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
function setSdf(bytes, n) { tex2(4, n, n, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, bytes); }
function shadowTarget(unit, n) { const t = tex2(unit, n, n, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL); const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return { t, f, n, m: new Float32Array(16), vp: new Float32Array(16), c: [1e9, 1e9] }; }
let shS, shD, ref = null, wake = null;
function setTier(i) { const sc = Q.scale; Object.assign(Q, TIERS[i], { tier: i }); Q.scale = sc; for (const s of [shS, shD]) if (s) { gl.deleteTexture(s.t); gl.deleteFramebuffer(s.f); } shS = shadowTarget(2, Q.shadow); shD = shadowTarget(3, Q.dyn || 4);
  if (wake) { gl.deleteTexture(wake.t); gl.deleteFramebuffer(wake.f); } const t = tex2(6, Q.wake, Q.wake, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null), f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null); wake = { t, f, n: Q.wake, c: [0, 0, 110] }; if (ref) ref.w = 0; canvas.width = 0; }
function resize() { const d = Math.min(devicePixelRatio || 1, Q.dpr) * Q.scale, w = Math.max(2, innerWidth * d | 0), h = Math.max(2, innerHeight * d | 0); if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } view.aspect = w / h; if (!Q.refl) return;
  const rw = Math.max(2, w * Q.refl | 0), rh = Math.max(2, h * Q.refl | 0); if (ref && ref.w === rw && ref.h === rh) return; if (ref) { gl.deleteTexture(ref.t); gl.deleteFramebuffer(ref.f); gl.deleteRenderbuffer(ref.d); }
  ref = { w: rw, h: rh, t: tex2(5, rw, rh, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null), f: gl.createFramebuffer(), d: gl.createRenderbuffer() }; gl.bindRenderbuffer(gl.RENDERBUFFER, ref.d); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, rw, rh); gl.bindFramebuffer(gl.FRAMEBUFFER, ref.f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ref.t, 0); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, ref.d); gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
const LX = nrm(cross(SUN, [0, 1, 0])), LY = cross(LX, SUN);
function fitShadow(s, x, z, R, depth = 260) { const tx = 2 * R / s.n, a = Math.round((x * LX[0] + z * LX[2]) / tx) * tx, b = Math.round((x * LY[0] + z * LY[2]) / tx) * tx, c = x * SUN[0] + z * SUN[2], m = s.vp; m.set([LX[0] / R, LY[0] / R, -SUN[0] / depth, 0, LX[1] / R, LY[1] / R, -SUN[1] / depth, 0, LX[2] / R, LY[2] / R, -SUN[2] / depth, 0, -a / R, -b / R, c / depth, 1]); mul([.5, 0, 0, 0, 0, .5, 0, 0, 0, 0, .5, 0, .5, .5, .5, 1], m, s.m); s.c = [x, z]; }
// ================= sprites =================
const MAXP = 3000, sprites = [0, 1].map(() => { const data = new Float32Array(MAXP * 8), vao = gl.createVertexArray(), b = gl.createBuffer(); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW); for (const l of [0, 1]) { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.FLOAT, false, 32, l * 16); gl.vertexAttribDivisor(l, 1); } gl.bindVertexArray(null); return { data, vao, b, n: 0 }; });
// kind 0: billboard, premultiplied colour, a=0 is additive. kind 1: wake map stamp, g = ripple strength, b = foam
function sprite(kind, x, y, z, s, r, g, b, a) { const B = sprites[kind]; if (B.n >= MAXP) return; const o = B.n++ * 8, d = B.data; d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = s; d[o + 4] = r; d[o + 5] = g; d[o + 6] = b; d[o + 7] = a; }
const emptyVao = gl.createVertexArray(), stats = { calls: 0, tris: 0 }, WHITE3 = [1, 1, 1];
const draw3 = (g, n) => { gl.bindVertexArray(g.vao); gl.drawElements(gl.TRIANGLES, n, g.t, 0); stats.calls++; stats.tris += n / 3; };
function common(p, vp) { const u = p.u; gl.useProgram(p.p); gl.uniformMatrix4fv(u.uVP, false, vp); if (u.uCam) gl.uniform3fv(u.uCam, view.cam); if (u.uFog) gl.uniform1f(u.uFog, Q.fog); if (u.uS1) gl.uniformMatrix4fv(u.uS1, false, shS.m); if (u.uS2) gl.uniformMatrix4fv(u.uS2, false, shD.m); if (u.uShOn) gl.uniform2f(u.uShOn, shS.n, Q.dyn ? 1 : 0); if (u.uFocus) gl.uniform3fv(u.uFocus, view.focus); if (u.uFade) gl.uniform1f(u.uFade, view.fade); if (u.uFlash) gl.uniform1f(u.uFlash, 0); return u; }
function drawStatic(p, vp, chunks, detail, far) { const u = common(p, vp), c = view.cam; gl.uniformMatrix4fv(u.uM, false, IDENT); if (u.uTint) gl.uniform3fv(u.uTint, WHITE3); for (const k of chunks) { if (k.dist > far || !visible(vp, k.lo, k.hi)) continue; gl.uniform4fv(u.uO, k.o); draw3(k, k.dist < detail ? k.n : k.base); } }
function drawDyn(p, vp, items) { const u = common(p, vp); if (u.uFade) gl.uniform1f(u.uFade, 0); for (const it of items) { gl.uniform4fv(u.uO, it.mesh.o); gl.uniformMatrix4fv(u.uM, false, it.m); if (u.uTint) gl.uniform3fv(u.uTint, it.tint || WHITE3); if (u.uFlash) gl.uniform1f(u.uFlash, it.flash || 0); draw3(it.mesh, it.mesh.n); } }
function drawInst(p, vp, batches, t) { const u = common(p, vp), O = new Float32Array(4); for (const b of batches) { if (!b.n) continue; O[0] = t; O[3] = b.mesh.o[3]; gl.uniform4fv(u.uO, O); gl.bindVertexArray(b.mesh.vao); gl.drawElementsInstanced(gl.TRIANGLES, b.mesh.n, b.mesh.t, 0, b.n); stats.calls++; stats.tris += b.mesh.n / 3 * b.n; } }
function drawSkin(p, vp, people) { const u = common(p, vp); for (const h of people) { gl.uniform4fv(u.uO, h.mesh.o); gl.uniformMatrix4fv(u.uM, false, h.m); gl.uniformMatrix4fv(u.uB, false, h.bones); if (u.uPal) gl.uniform3fv(u.uPal, h.pal); if (u.uFlash) gl.uniform1f(u.uFlash, h.flash || 0); draw3(h.mesh, h.mesh.n); } }
function drawSky(p, mirror, t) { const u = p.u, a = view.th * view.aspect, s = view.th, m = mirror ? -1 : 1; gl.useProgram(p.p); gl.uniform3f(u.uF, view.f[0], view.f[1] * m, view.f[2]); gl.uniform3f(u.uR, view.r[0] * a, view.r[1] * a * m, view.r[2] * a); gl.uniform3f(u.uU, view.u[0] * s, view.u[1] * s * m, view.u[2] * s); gl.uniform1f(u.uT, t % 5000); gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); }
const MIRROR = new Float32Array([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); let frameNo = 0;
// F: { chunks (sorted near to far, .dist set), inst, trees, items, people, city: bump when the city or trees near the player change }
function render(F, t) {
  stats.calls = stats.tris = 0; frameNo++; for (const b of [...F.inst, ...F.trees]) if (b.dirty) { b.upload(); b.dirty = false; } for (const B of sprites) if (B.n) { gl.bindBuffer(gl.ARRAY_BUFFER, B.b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, B.data, 0, B.n * 8); }
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); const fx = view.focus[0], fz = view.focus[2], ax = fx + view.f[0] * Q.range * .45, az = fz + view.f[2] * Q.range * .45;
  gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2.6, 6);
  if (Math.hypot(ax - shS.c[0], az - shS.c[1]) > Q.range * .16 || shS.city !== F.city) { shS.city = F.city; fitShadow(shS, ax, az, Q.range); gl.bindFramebuffer(gl.FRAMEBUFFER, shS.f); gl.viewport(0, 0, shS.n, shS.n); gl.clear(gl.DEPTH_BUFFER_BIT); drawStatic(P.statD, shS.vp, F.chunks, 0, 1e9); drawInst(P.instD, shS.vp, F.trees, t); }
  if (Q.dyn) { fitShadow(shD, fx + view.f[0] * 24, fz + view.f[2] * 24, 38, 60); gl.bindFramebuffer(gl.FRAMEBUFFER, shD.f); gl.viewport(0, 0, shD.n, shD.n); gl.clear(gl.DEPTH_BUFFER_BIT); drawDyn(P.statD, shD.vp, F.items.filter(i => i.near)); drawInst(P.instD, shD.vp, F.inst.filter(b => b.shadow), t); drawSkin(P.skinD, shD.vp, F.people.filter(i => i.near)); }
  gl.disable(gl.POLYGON_OFFSET_FILL);
  // wake
  const W = wake.c; W[0] = Math.round(fx + view.f[0] * 30); W[1] = Math.round(fz + view.f[2] * 30); gl.bindFramebuffer(gl.FRAMEBUFFER, wake.f); gl.viewport(0, 0, wake.n, wake.n); gl.clearColor(.502, .502, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); if (sprites[1].n) { gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.useProgram(pWake.p); gl.uniform3fv(pWake.u.uWk, W); gl.bindVertexArray(sprites[1].vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sprites[1].n); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); }
  if (Q.refl && (Q.tier === 2 || frameNo & 1)) { const vp = mul(view.vp, MIRROR); gl.bindFramebuffer(gl.FRAMEBUFFER, ref.f); gl.viewport(0, 0, ref.w, ref.h); gl.clear(gl.DEPTH_BUFFER_BIT); drawDyn(P.statR, vp, F.items); drawStatic(P.statR, vp, F.chunks, 0, Q.far * .5); drawInst(P.instR, vp, F.trees, t); drawSky(pSkyR, true, t); }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); gl.clear(gl.DEPTH_BUFFER_BIT);
  drawDyn(P.stat, view.vp, F.items); drawSkin(P.skin, view.vp, F.people); drawStatic(P.stat, view.vp, F.chunks, Q.detail, Q.far); drawInst(P.inst, view.vp, F.inst, t);
  let u = common(P.land, view.vp); gl.uniform1f(u.uY, 1.35); gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 6);
  u = common(P.water, view.vp); gl.uniform1f(u.uY, 0); gl.uniform1f(u.uT, t % 2000); gl.uniform1f(u.uRefOn, Q.refl ? 1 : 0); gl.uniform2f(u.uRes, canvas.width, canvas.height); gl.uniform3fv(u.uWk, W); gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 6);
  drawSky(pSky, false, t);
  gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); drawInst(P.tree, view.vp, F.trees, t); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
  if (sprites[0].n) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); u = pPart.u; gl.useProgram(pPart.p); gl.uniformMatrix4fv(u.uVP, false, view.vp); gl.uniform3fv(u.uR, view.r); gl.uniform3fv(u.uU, view.u); gl.bindVertexArray(sprites[0].vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sprites[0].n); gl.depthMask(true); gl.disable(gl.BLEND); }
  gl.bindVertexArray(null); for (const B of sprites) B.n = 0; }
