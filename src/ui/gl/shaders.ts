/** GLSL for the 3D board. Colours are lit in linear space and tone-mapped at the end of each shader. */
const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DShadow;
`;

const LIGHT = `
uniform vec3 u_eye;
uniform vec3 u_sun;
uniform mat4 u_shadowM;
uniform sampler2DShadow u_shadow;
const float PI = 3.14159265;
float hash(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
float shadowAt(vec3 p, vec3 n){
  vec4 s = u_shadowM*vec4(p+n*.02,1.); vec3 q = s.xyz*.5+.5;
  if(q.x<0.||q.x>1.||q.y<0.||q.y>1.||q.z>1.) return 1.;
  float a=0.; vec2 t=vec2(1./2048.);
  for(int i=-1;i<=1;i++) for(int j=-1;j<=1;j++) a+=texture(u_shadow,vec3(q.xy+vec2(i,j)*t*1.4,q.z-.0012));
  return a/9.;
}
float ggx(vec3 n, vec3 v, vec3 l, float r){
  vec3 h=normalize(v+l); float a=r*r; float a2=a*a; float d=max(dot(n,h),0.); d=d*d*(a2-1.)+1.;
  float k=(r+1.)*(r+1.)/8.; float nv=max(dot(n,v),.02), nl=max(dot(n,l),0.);
  return a2/(PI*d*d) * nl/((nv*(1.-k)+k)*(nl*(1.-k)+k)*4.);
}
/* Four floodlight pylons: one key light with shadows, three softer fills, plus sky and grass bounce. */
vec3 shade(vec3 p, vec3 n, vec3 v, vec3 alb, float rough, float metal, float ao, float sh){
  vec3 f0 = mix(vec3(.04), alb, metal);
  vec3 fr = f0 + (max(vec3(1.-rough),f0)-f0)*pow(1.-max(dot(n,v),0.),5.);
  vec3 dif = alb*(1.-metal);
  vec3 c = vec3(0.);
  c += (dif/PI*max(dot(n,u_sun),0.) + f0*ggx(n,v,u_sun,rough))*vec3(1.,.96,.88)*5.2*sh;
  vec3 L[3]; L[0]=normalize(vec3(-u_sun.x,u_sun.y*.9,u_sun.z)); L[1]=normalize(vec3(.55,.75,-.75)); L[2]=normalize(vec3(-.7,.6,-.6));
  for(int i=0;i<3;i++) c += (dif/PI*max(dot(n,L[i]),0.) + f0*ggx(n,v,L[i],rough))*(i==0?vec3(.75,.85,1.)*1.2:vec3(.7,.82,1.)*1.15);
  vec3 sky = mix(vec3(.05,.13,.06), vec3(.34,.42,.62), n.y*.5+.5);
  c += (dif*sky + fr*mix(vec3(.04,.06,.05), vec3(.55,.65,.9), smoothstep(-.2,.8,reflect(-v,n).y))*.55)*ao;
  return c;
}
vec3 tone(vec3 x){ x*=.92; x=(x*(2.51*x+.03))/(x*(2.43*x+.59)+.14); return pow(clamp(x,0.,1.),vec3(1./2.2)); }
`;

export const MESH_VS = `${HEAD}
layout(location=0) in vec3 a_pos; layout(location=1) in vec3 a_nrm;
layout(location=2) in vec4 a_w0; layout(location=3) in vec3 a_w1;
layout(location=4) in vec4 i_pos; layout(location=5) in vec4 i_kit; layout(location=6) in vec4 i_ink;
layout(location=7) in vec4 i_skin; layout(location=8) in vec4 i_hair;
uniform mat4 u_vp; uniform mat3 u_spin;
out vec3 v_p, v_n, v_l; out vec4 v_w0; out vec3 v_w1; flat out vec4 v_kit, v_ink, v_skin, v_hair;
void main(){
  vec3 p=a_pos, n=a_nrm;
  float t=i_kit.w; float c=cos(t), s=sin(t);           // lean forward while moving
  p.yz = mat2(c,s,-s,c)*p.yz; n.yz = mat2(c,s,-s,c)*n.yz;
  p*=i_ink.w;
  float cy=cos(i_pos.w), sy=sin(i_pos.w);
  p.xz = mat2(cy,-sy,sy,cy)*p.xz; n.xz = mat2(cy,-sy,sy,cy)*n.xz;
  v_l = u_spin*a_nrm; v_p = p+i_pos.xyz; v_n = n; v_w0=a_w0; v_w1=a_w1; v_kit=i_kit; v_ink=i_ink; v_skin=i_skin; v_hair=i_hair;
  gl_Position = u_vp*vec4(v_p,1.);
}`;

export const SHADOW_FS = `${HEAD} void main(){}`;

export const MESH_FS = `${HEAD}${LIGHT}
in vec3 v_p, v_n, v_l; in vec4 v_w0; in vec3 v_w1; flat in vec4 v_kit, v_ink, v_skin, v_hair;
uniform int u_mode; uniform vec3 u_boot; uniform vec3 u_ico[12];
out vec4 o;
void main(){
  vec3 n=normalize(v_n), v=normalize(u_eye-v_p);
  vec3 alb; float rough=.55, metal=0.;
  if(u_mode==1){                                        // the ball: black pentagons on white
    float m=0.; vec3 l=normalize(v_l); for(int i=0;i<12;i++) m=max(m,dot(l,u_ico[i]));
    float e=fwidth(m)+.004; alb=mix(vec3(.92),vec3(.02),smoothstep(.93-e,.93+e,m)); rough=.3;
  } else {
    vec4 a=v_w0*v_w0*v_w0; vec3 b=v_w1*v_w1*v_w1; float s=a.x+a.y+a.z+a.w+b.x+b.y+b.z; a/=s; b/=s;
    vec3 shorts=mix(v_kit.rgb,v_ink.rgb,.82);
    alb = a.x*v_kit.rgb + a.y*shorts + a.z*v_skin.rgb + a.w*v_hair.rgb + b.x*v_kit.rgb*.85 + b.y*u_boot + b.z*v_ink.rgb;
    rough = .62*a.x+.6*a.y+.46*a.z+.75*a.w+.7*b.x+.28*b.y+.5*b.z;
    if(u_mode==2){ metal=b.y; rough=mix(.3,.24,b.y); }    // lacquered base with a gold ring
    if(u_mode==0) alb += a.z*vec3(.03,.008,.0);
  }
  float ao = mix(.45,1.,smoothstep(0.,.55,v_p.y))*mix(.7,1.,n.y*.5+.5);
  float sh = shadowAt(v_p,n);
  vec3 c = shade(v_p,n,v,alb,rough,metal,ao,sh);
  c += v_kit.rgb*pow(1.-max(dot(n,v),0.),3.)*.35;         // rim in team colour
  o=vec4(tone(c),1.);
}`;

export const PITCH_VS = `${HEAD}
layout(location=0) in vec3 a_pos; layout(location=1) in vec3 a_nrm; layout(location=2) in vec2 a_uv;
uniform mat4 u_vp; out vec3 v_p, v_n; out vec2 v_uv;
void main(){ v_p=a_pos; v_n=a_nrm; v_uv=a_uv; gl_Position=u_vp*vec4(a_pos,1.); }`;

export const PITCH_FS = `${HEAD}${LIGHT}
in vec3 v_p, v_n; in vec2 v_uv; uniform sampler2D u_tex; uniform int u_mode; uniform vec3 u_side; uniform float u_t; uniform vec3 u_ca, u_cb;
out vec4 o;
void main(){
  vec3 n=normalize(v_n), v=normalize(u_eye-v_p); float sh=1.;
  if(u_mode==0){                                        // playing surface
    vec3 t=pow(texture(u_tex,v_uv).rgb,vec3(2.2));
    bool grass = abs(v_p.x)<8. && abs(v_p.z)<12.;
    float dist=length(u_eye-v_p);
    float fade=1.-smoothstep(14.,46.,dist);
    if(grass){
      t=mix(vec3(dot(t,vec3(.2,.7,.1))),t,1.12)*.62;
      float a=noise(v_p.xz*vec2(38.,14.)), b=noise(v_p.xz*2.1), c=noise(v_p.xz*90.);
      t*=.86+.2*b+(a-.5)*.42*fade+(c-.5)*.35*fade;
      n=normalize(n+vec3(a-.5,0.,c-.5)*.35*fade);
    }
    sh=shadowAt(v_p,n);
    vec3 c=shade(v_p,n,v,t,grass?.82:.3,0.,1.,sh);
    float pool=1.-.22*smoothstep(6.,16.,length(v_p.xz*vec2(1.15,.85)));
    o=vec4(tone(c*pool),1.); return;
  }
  if(u_mode==1){                                        // slab edge with a gold inlay
    float g=smoothstep(.012,.0,abs(v_p.y+.16)-.03);
    vec3 c=shade(v_p,n,v,mix(u_side,vec3(.95,.68,.24),g),mix(.22,.3,g),g,.9,1.);
    o=vec4(tone(c),1.); return;
  }
  if(u_mode==2){                                        // dark arena floor around the board
    vec2 d=max(abs(v_p.xz)-vec2(9.1,13.6),0.); float e=length(d);
    float contact=smoothstep(0.,1.6,e);
    float tile=smoothstep(.0,.02,min(abs(fract(v_p.x/3.)-.5),abs(fract(v_p.z/3.)-.5)));
    vec3 base=vec3(.003,.006,.015)*(.8+.4*noise(v_p.xz*.7))*mix(.6,1.,tile);
    vec3 c=base*mix(.25,1.,contact)+vec3(.008,.014,.034)*exp(-e*.36)*contact;
    c+=vec3(.9,.62,.2)*exp(-e*2.2)*.05;
    c=mix(c,vec3(.006,.012,.03),smoothstep(10.,34.,length(v_p.xz)));
    o=vec4(tone(c*1.6),1.); return;
  }
  if(u_mode==3){                                        // LED boards
    vec2 uv=vec2(v_uv.x-u_t*.018,v_uv.y); vec3 t=texture(u_tex,uv).rgb;
    vec2 px=fract(v_uv*vec2(1400.,30.)); float dotp=smoothstep(.62,.3,length(px-.5));
    float far=smoothstep(12.,34.,length(u_eye-v_p));
    o=vec4(t*mix(dotp*1.25,.95,far)+vec3(.01,.016,.035),1.); return;
  }
  // crowd in the stands
  vec2 s=v_uv*vec2(330.,44.); vec2 id=floor(s), f=fract(s)-.5;
  float h=hash(id), h2=hash(id+7.7);
  float sway=sin(u_t*3.+h*40.)*.08;
  float head=smoothstep(.36,.2,length(f-vec2(0.,.12+sway))), body=smoothstep(.42,.3,length((f+vec2(0.,.22-sway))*vec2(.95,1.2)));
  vec3 shirt=h<.36?u_ca:h<.72?u_cb:mix(vec3(.6),vec3(.12,.14,.2),h2);
  vec3 c=vec3(.004,.007,.016);
  c=mix(c,shirt*.22,body*step(.08,h2)); c=mix(c,mix(vec3(.3,.17,.1),vec3(.55,.36,.26),h2)*.3,head*step(.08,h2));
  float aisle=step(.04,abs(fract(v_uv.x*20.)-.5)); c*=mix(.25,1.,aisle);
  float fl=step(.985,h)*pow(max(0.,sin(u_t*(1.+h2*2.)+h2*60.)),24.);
  c+=vec3(.8,.9,1.)*fl*head*3.;
  c*=mix(1.25,.35,v_uv.y);
  o=vec4(tone(c*.95),1.);
}`;

/** Glowing marks on the grass, billboards (role tags, light flares, confetti) share one instanced quad. */
export const SPRITE_VS = `${HEAD}
layout(location=0) in vec2 a_q;
layout(location=1) in vec4 i_pos; layout(location=2) in vec4 i_size; layout(location=3) in vec4 i_col; layout(location=4) in vec4 i_ink;
uniform mat4 u_vp; uniform vec3 u_right, u_up; uniform float u_flat;
out vec2 v_q; flat out vec4 v_col, v_ink, v_size; 
void main(){
  v_q=a_q; v_col=i_col; v_ink=i_ink; v_size=i_size;
  vec2 q=a_q*i_size.xy; float c=cos(i_size.z), s=sin(i_size.z); q=mat2(c,s,-s,c)*q;
  vec3 p=i_pos.xyz + (u_flat>.5 ? vec3(q.x,0.,q.y) : u_right*q.x+u_up*q.y);
  gl_Position=u_vp*vec4(p,1.);
  if(u_flat<.5 && i_pos.w<1.5) gl_Position.z-=.004*gl_Position.w*step(.5,i_pos.w);
}`;

export const SPRITE_FS = `${HEAD}
in vec2 v_q; flat in vec4 v_col, v_ink, v_size; uniform sampler2D u_atlas; uniform float u_t; out vec4 o;
float ring(float d,float r,float w){ float e=fwidth(d)*1.2; return smoothstep(w+e,w-e,abs(d-r)); }
float box(vec2 p,vec2 b,float r){ vec2 q=abs(p)-b+r; return length(max(q,0.))+min(max(q.x,q.y),0.)-r; }
void main(){
  int k=int(v_size.w+.5); float d=length(v_q), a=0.; vec3 c=v_col.rgb; float pulse=.5+.5*sin(u_t*4.);
  if(k==0){ float e=fwidth(d); a=smoothstep(.5+e,.5-e,d)*.95+smoothstep(1.,.45,d)*.35; c=mix(c,vec3(1.),smoothstep(.45,.1,d)*.5); }
  else if(k==1){ a=ring(d,.84,.075)+smoothstep(.3,0.,abs(d-.84))*.35; }
  else if(k==2){ float g=step(.35,fract(atan(v_q.y,v_q.x)/6.2831853*10.+u_t*.15)); a=ring(d,.84,.075)*g+smoothstep(.3,0.,abs(d-.84))*.22; }
  else if(k==3){ float m=abs(v_q.x)+abs(v_q.y); float e=fwidth(m); a=smoothstep(.6+e,.6-e,m)+smoothstep(1.,.5,m)*.3; }
  else if(k==4){ float b=box(v_q,vec2(.86),.24); float e=fwidth(b); a=smoothstep(.09+e,.09-e,abs(b))+smoothstep(.0,-.8,b)*.0+(b<0.?.22+.14*pulse:0.); }
  else if(k==5){ float r=.86+.05*pulse; a=ring(d,r,.075)+smoothstep(.34,0.,abs(d-r))*(.4+.3*pulse)+smoothstep(1.,0.,d)*.3; }
  else if(k==6){ float b=box(v_q,vec2(.95),.12); a=b<0.?.2+.06*pulse:0.; }
  else if(k==7){ float g=step(.4,fract(v_q.x*v_ink.x+u_t*.4)); a=smoothstep(1.,.55,abs(v_q.y))*(.35+.65*g); }
  else if(k==8){ a=smoothstep(1.,0.,d); a*=a; }
  else if(k==9){                                        // role tag
    vec2 p=v_q*vec2(1.72,1.); float b=box(p,vec2(1.6,.88),.5); float e=fwidth(b);
    float inside=smoothstep(e,-e,b); float edge=smoothstep(e,-e,abs(b+.1)-.075);
    vec2 uv=vec2((v_ink.w+ (v_q.x*.5+.5))/8., .5-v_q.y*.5); float t=texture(u_atlas,uv).r;
    c=mix(v_col.rgb,v_ink.rgb,max(edge*.9,t)); o=vec4(c,inside); if(inside<.02) discard; return;
  }
  else if(k==10){ o=vec4(c,1.); return; }
  else { a=(1.-abs(v_q.x))*smoothstep(1.,-1.,v_q.y); }
  a*=v_col.a; if(a<.004) discard; o=vec4(c,clamp(a,0.,1.));
}`;

export const NET_FS = `${HEAD}
in vec2 v_uv; in vec3 v_p, v_n; out vec4 o; uniform float u_t;
void main(){ vec2 g=abs(fract(v_uv)-.5); vec2 w=fwidth(v_uv); vec2 l=smoothstep(w*1.2+.05,vec2(.02),.5-g);
  float a=max(l.x,l.y); float thin=clamp(1.-max(w.x,w.y)*1.4,.25,1.); o=vec4(vec3(.93,.96,1.),mix(.2,a*.8,thin)+.05); }`;
