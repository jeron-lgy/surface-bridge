function createMaterialViewer(canvas,root,initialModel="sphere") {
    const T=Studio3D, scene=new T.Scene(), camera=new T.PerspectiveCamera(37,1,.05,50);
    const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,preserveDrawingBuffer:false});
    renderer.setPixelRatio(Math.min(2,devicePixelRatio));
    renderer.toneMapping=T.ACESFilmicToneMapping;
    renderer.toneMappingExposure=.9;
    const pmrem=new T.PMREMGenerator(renderer), room=new T.RoomEnvironment();
    const environment=pmrem.fromScene(room,.035);
    room.dispose(); pmrem.dispose();
    scene.environment=environment.texture;
    scene.environmentIntensity=.64;
    const key=new T.DirectionalLight(0xfff5e8,2.05), rim=new T.DirectionalLight(0xe2eeff,2.1);
    key.position.set(-3,4,2); rim.position.set(3,1,-2);
    let model=initialModel;
    const ball=new T.Mesh(StudioModels.build(model,T,root),new T.MeshStandardMaterial());
    ball.visible=false;
    scene.add(ball,key,rim,new T.HemisphereLight(0xf1f6ff,0x8f877a,.36));
    let zoom=1, frame=0, drag=null, disposed=false, textures=[];
    function draw() {
        if (disposed || frame) return;
        frame=requestAnimationFrame(()=>{
            frame=0;
            const w=canvas.clientWidth,h=canvas.clientHeight;
            if (!w || !h) return;
            camera.aspect=w/h;
            camera.position.z=1+(4.05/Math.min(camera.aspect,1)-1)/zoom;
            camera.updateProjectionMatrix();
            renderer.setSize(w,h,false);
            renderer.render(scene,camera);
        });
    }
    function reset() { zoom=1; StudioModels.orient(ball,model); draw(); }
    function configure(mat) {
        mat.vertexColors=model==="shader";
        mat.side=model==="cloth"?T.DoubleSide:0;
        mat.needsUpdate=true;
    }
    function setModel(type) {
        if(model===type) return;
        const mesh=StudioModels.build(type,T,root);
        ball.geometry.dispose();
        ball.geometry=mesh;model=type;
        configure(ball.material);reset();
    }
    function snapshot(current=false) {
        if(!ball.visible || disposed) throw Error(SurfaceLocale.t("studio.noImages"));
        const image=document.createElement("canvas");
        image.width=image.height=512;
        const ctx=image.getContext("2d"), rotation=ball.rotation.clone(),ratio=renderer.getPixelRatio();
        const aspect=camera.aspect,z=camera.position.z,w=canvas.width,h=canvas.height;
        try {
            if(!current) StudioModels.orient(ball,model);
            camera.aspect=1;camera.position.z=current?1+3.05/zoom:model==="cloth"?3.15:3.55;
            camera.updateProjectionMatrix();
            renderer.setPixelRatio(1);
            renderer.setSize(512,512,false);
            renderer.render(scene,camera);
            ctx.drawImage(canvas,0,0);
            return image.toDataURL("image/png");
        } finally {
            ball.rotation.copy(rotation);camera.aspect=aspect;camera.position.z=z;
            camera.updateProjectionMatrix();
            renderer.setPixelRatio(ratio);
            renderer.setSize(w/ratio,h/ratio,false);
            draw();
        }
    }
    function magnify(by) { zoom=Math.max(.46,Math.min(6,zoom*by)); draw(); }
    const observer=new ResizeObserver(draw);
    observer.observe(canvas);
    canvas.onpointerdown=e=>{
        if (e.button!==0) return;
        canvas.setPointerCapture(e.pointerId);
        drag=e;
    };
    canvas.onlostpointercapture=()=>{drag=null;};
    canvas.onpointermove=e=>{
        if (!drag || drag.pointerId!==e.pointerId) return;
        ball.rotateOnWorldAxis(ball.position.clone().set(0,1,0),(e.clientX-drag.clientX)*.011);
        ball.rotateOnWorldAxis(ball.position.clone().set(1,0,0),(e.clientY-drag.clientY)*.011);
        drag=e; draw();
    };
    canvas.onwheel=e=>{e.preventDefault();magnify(Math.exp(-e.deltaY*.0013));};
    canvas.ondblclick=reset;
    reset();
    const slots={albedo:"map",normal:"normalMap",roughness:"roughnessMap",metallic:"metalnessMap",
        ao:"aoMap",opacity:"alphaMap",bump:"bumpMap",displacement:"bumpMap"};
    async function replace({maps,options},valid,maxSize=1536) {
        const images=new Map(),next=[],skipped=[];
        const mat=new T.MeshStandardMaterial({color:0xffffff,roughness:.54,metalness:0,bumpScale:.025});
        configure(mat);
        let applied=0;
        try {
            for (const [role,file] of Object.entries(maps)) {
                if (!valid() || disposed) return [];
                const slot=slots[role];
                if (!slot || (role==="displacement" && (maps.bump || maps.normal))) {skipped.push(role);continue;}
                const op=options[role];
                try {
                    if (!images.has(file)) {
                        let img;
                        if(!canvas.isConnected && typeof createImageBitmap==="function") {
                            const bytes=await require("fs").promises.readFile(file);
                            img=await createImageBitmap(new Blob([bytes]),{premultiplyAlpha:"none"});
                        } else {
                            img=new Image();
                            img.src=require("url").pathToFileURL(file).href;
                            await img.decode();
                        }
                        images.set(file,img);
                    }
                    const img=images.get(file);
                    const scale=Math.min(1,maxSize/Math.max(img.width,img.height));
                    const tile=document.createElement("canvas");
                    tile.width=Math.max(1,Math.round(img.width*scale));
                    tile.height=Math.max(1,Math.round(img.height*scale));
                    const ctx=tile.getContext("2d");
                    ctx.drawImage(img,0,0,tile.width,tile.height);
                    if (["R","G","B","invert"].includes(op)) {
                        const pixels=ctx.getImageData(0,0,tile.width,tile.height), data=pixels.data;
                        const channel="RGB".indexOf(op);
                        for(let i=0;i<data.length;i+=4) {
                            const v=channel<0 ? 255-data[i] : data[i+channel];
                            data[i]=data[i+1]=data[i+2]=v;
                        }
                        ctx.putImageData(pixels,0,0);
                    }
                    const tex=new T.Texture(tile);
                    tex.wrapS=tex.wrapT=T.RepeatWrapping;
                    tex.colorSpace=role==="albedo"?T.SRGBColorSpace:T.NoColorSpace;
                    tex.anisotropy=4; tex.needsUpdate=true;
                    mat[slot]=tex;
                    if (role==="normal" && op==="flipY") mat.normalScale.y=-1;
                    if (role==="roughness") mat.roughness=1;
                    if (role==="metallic") mat.metalness=1;
                    if (role==="opacity") mat.transparent=true;
                    next.push(tex); applied++;
                } catch { skipped.push(role); }
            }
            if (!valid() || disposed) return [];
            if (!applied) throw new Error(SurfaceLocale.t("studio.noImages"));
            configure(mat); // The model may have changed while textures were decoding.
            textures.forEach(t=>t.dispose()); ball.material.dispose();
            textures=next; ball.material=mat; ball.visible=true;
            draw(); return skipped;
        } finally {
            for(const img of images.values())img.close?.();
            if (ball.material!==mat) {next.forEach(t=>t.dispose());mat.dispose();}
        }
    }
    function dispose() {
        disposed=true; cancelAnimationFrame(frame); observer.disconnect();
        canvas.onwheel=canvas.ondblclick=canvas.onpointerdown=canvas.onpointermove=canvas.onlostpointercapture=null;
        textures.forEach(t=>t.dispose()); ball.geometry.dispose(); ball.material.dispose();
        environment.dispose();renderer.dispose();renderer.forceContextLoss();
    }
    function clear() {ball.visible=false;draw();}
    return {reset,magnify,replace,dispose,clear,setModel,snapshot};
}
