"""ref.py VIDEO : cut lengths, luma/chroma, motion, black gaps (JSON)."""
import sys, json, cv2, numpy as np
c=cv2.VideoCapture(sys.argv[1]); fps=c.get(5) or 30; prev=ph=None; D=[];M=[];L=[];A=[];B=[];SAT=[]
while True:
    ok,fr=c.read()
    if not ok: break
    s=cv2.resize(fr,(180,320)); g=cv2.cvtColor(s,6); lab=cv2.cvtColor(s,cv2.COLOR_BGR2LAB)
    hsv=cv2.cvtColor(s,cv2.COLOR_BGR2HSV); h=cv2.calcHist([hsv],[0,1,2],None,[12,6,6],[0,180,0,256,0,256]); cv2.normalize(h,h,1,0,cv2.NORM_L1)
    D.append(0 if ph is None else cv2.compareHist(ph,h,cv2.HISTCMP_BHATTACHARYYA)); M.append(0 if prev is None else float(cv2.absdiff(prev,g).mean()))
    m=lab.reshape(-1,3).mean(0); L.append(m[0]/2.55);A.append(m[1]-128);B.append(m[2]-128);SAT.append(hsv[...,1].mean()/2.55); ph,prev=h,g
D,L=np.array(D),np.array(L); cuts=[0]
for i in range(1,len(D)):
    loc=np.median(D[max(0,i-8):i+9])
    if D[i]>max(.25,3*loc) and (i-cuts[-1])/fps>=.2: cuts.append(i)
e=cuts+[len(D)]; sh=np.diff(e)/fps
print(json.dumps({'dur':round(len(D)/fps,2),'shots':len(sh),'cuts_s':[round(x/fps,2) for x in cuts[1:]],
'shot_len':{'median':round(float(np.median(sh)),2),'p10':round(float(np.percentile(sh,10)),2),'p90':round(float(np.percentile(sh,90)),2)},
'black_pct':round(float((L<4).mean()*100),1),
'grade':{'L_mean':round(float(L.mean()),1),'a':round(float(np.mean(A)),1),'b':round(float(np.mean(B)),1),'sat':round(float(np.mean(SAT)),1)},
'per_shot_L':[round(float(L[i:j].mean()),1) for i,j in zip(e,e[1:])],
'motion':round(float(np.mean(M)),2)}))
