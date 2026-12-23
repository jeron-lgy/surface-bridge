// Bundle with esbuild 0.25.12 and three 0.180.0, with --bundle --minify --global-name=Studio3D
export { WebGLRenderer, Scene, PerspectiveCamera, SphereGeometry, PlaneGeometry, BufferGeometry,
    Float32BufferAttribute, DoubleSide, RepeatWrapping, Mesh, MeshStandardMaterial,
    DirectionalLight, HemisphereLight, PMREMGenerator, Texture, SRGBColorSpace, NoColorSpace, ACESFilmicToneMapping } from "three";
export { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
