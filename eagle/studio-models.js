// Original preview meshes. The cloth uses an offline simulation and its undeformed grid UVs.
const StudioModels=(()=>{
    function cloth(T,root) {
        root ||= require("url").fileURLToPath(new URL(".",document.baseURI));
        const n=72, data=require("fs").readFileSync(require("path").join(root,"vendor","drape.bin"));
        if(data.length!==6*(n+1)**2) throw Error("drape.bin");
        const mesh=new T.PlaneGeometry(2,2,n,n),xyz=mesh.attributes.position;
        for(let i=0;i<xyz.array.length;i++) xyz.array[i]=data.readInt16LE(i*2)/32767*1.16;
        mesh.computeVertexNormals();
        return mesh;
    }
    function shader(T) {
        // Radius, height, occlusion, depth of the three alignment marks.
        const rings=[[0,.805]];
        for(let i=1;i<=22;i++) rings.push([.63*i/22,.805-.016*(i/22)**2]);
        rings.push([.643,.787],[.652,.781],[.656,.772],[.656,.760],[.655,.709,.72],
            [.653,.699,.39],[.674,.693,.34],[.687,.709,.62],[.696,.718,.88],[.705,.721],
            [.719,.718],[.745,.681],[.784,.627],[.812,.588],[.819,.572],[.82,.563],
            [.817,.552,.75],[.795,.535,.44],[.758,.50,.2],[.755,.49,.16],[.758,.414,.14],
            [.765,.405,.43],[.825,.404,.78],[.884,.404,1,.045],[.903,.401,1,.05],
            [.913,.392,1,.05],[.919,.376,1,.05],[.942,.31,1,.05],[.949,.289,1,.05],
            [.951,.274,1,.047],[.95,.266,.91,.043],[.919,.25,.55,.02],[.907,.241,.32],
            [.908,.204,.4],[.962,.202,.7],[.971,.199],[.981,.188]);
        for(let i=0;i<=64;i++) {
            const a=.177-i*(Math.PI/2+.177)/64;
            rings.push([Math.cos(a),Math.sin(a)]);
        }
        const N=288,positions=[],uv=[],color=[],indices=[];
        let distance=0;
        for(let j=0;j<rings.length;j++){
            const [r,y,light=1,cut=0]=rings[j];
            if(j) distance+=Math.hypot(r-rings[j-1][0],y-rings[j-1][1]);
            for(let i=0;i<=N;i++) {
                const a=2*Math.PI*i/N, x=Math.sin(a), z=Math.cos(a);
                const groove=Math.max(0,Math.min(1,3-Math.abs(((i+52)%96)-48)));
                const radius=r-cut*groove;
                positions.push(radius*x,y,radius*z);
                if(j<=28) uv.push(.5+radius*x*.373,.5-radius*z*.373);
                else uv.push(2*i/N,1-distance*.35);
                const c=light*(1-6*cut*groove);
                color.push(c,c,c);
                const k=j*(N+1)+i;
                if(i && j) indices.push(k-N-2,k-1,k-N-1,k-N-1,k-1,k);
            }
        }
        const mesh=new T.BufferGeometry();
        mesh.setAttribute("position",new T.Float32BufferAttribute(positions,3));
        mesh.setAttribute("uv",new T.Float32BufferAttribute(uv,2));
        mesh.setAttribute("color",new T.Float32BufferAttribute(color,3));
        mesh.setIndex(indices);
        mesh.computeVertexNormals();
        const normals=mesh.attributes.normal;
        for(let i=0;i<=N;i++) normals.setXYZ(i,0,1,0);
        for(let j=1;j<rings.length;j++) {
            const k=j*(N+1);
            normals.setXYZ(k+N,normals.getX(k),normals.getY(k),normals.getZ(k));
        }
        return mesh;
    }
    function build(type,T,root) {
        if(type==="cloth") return cloth(T,root);
        if(type==="shader") return shader(T);
        return new T.SphereGeometry(1,144,96);
    }
    function orient(ball,type) {
        if(type==="cloth") ball.rotation.set(.36,-.78,.045);
        else if(type==="shader") ball.rotation.set(.96,0,-.68,"ZXY");
        else ball.rotation.set(.12,-.42,0);
    }
    return {build,orient};
})();
