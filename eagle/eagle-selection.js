const EagleSelection=(()=>{
    function create({eagle,t,libraryKey,source,TextureMaps,http}) {
        async function readSelection() {
            let timer;
            try {
                return await Promise.race([
                    eagle.folder.getSelected(),
                    new Promise((_, reject) => {
                        timer = setTimeout(() => reject(new Error(t("plugin.eagleDidNotReturnTheSelectedFolder"))), 5000);
                    })
                ]);
            } finally {
                clearTimeout(timer);
            }
        }

        function libraryFolders() {
            return new Promise((resolve, reject) => {
                const request = http().get("http://127.0.0.1:41595/api/folder/list", response => {
                    let body = "";
                    response.setEncoding("utf8");
                    response.on("data", chunk => { body += chunk; });
                    response.on("error", reject);
                    response.on("end", () => {
                        try {
                            const result = JSON.parse(body);
                            if (result.status !== "success" || !Array.isArray(result.data))
                                throw new Error(t("plugin.couldNotReadLibraryFolders"));
                            resolve(result.data);
                        } catch (error) { reject(error); }
                    });
                });
                request.setTimeout(6000, () => request.destroy(new Error(t("plugin.libraryFolderRequestTimedOut"))));
                request.on("error", reject);
            });
        }

        async function folderChoices() {
            const roots = await libraryFolders();
            const choices = [];
            function visit(folder, parentPath) {
                const label = parentPath ? parentPath + " / " + folder.name : folder.name;
                choices.push({ ...folder, displayPath: label });
                for (const child of folder.children || []) visit(child, label);
            }
            for (const root of roots) visit(root, "");
            return choices;
        }

        async function folderRows(folder) {
                const rows = [];
                if (source() !== libraryKey()) throw new Error(t("linked.wrongLibrary"));
                const children = (folder.children || []).filter(child =>
                    /^(?:1k|2k|4k|8k|16k|32k|512|1024|2048|4096|8192|16384|32768)$/i.test(child.name.trim()));
                const seen = new Set();
                for (const source of [folder, ...children]) {
                    const items = await eagle.item.get({folders:[source.id]});
                    const direct = items.filter(i => !Array.isArray(i.folders) || i.folders.includes(source.id));
                    for (const row of TextureMaps.analyse(folder, direct)) {
                        if (row.item.id && seen.has(row.item.id)) continue;
                        seen.add(row.item.id);
                        row.folderSize = TextureMaps.resolution(source.name);
                        rows.push(row);
                    }
                }
                return {rows, children};
        }
        return {readSelection,folderChoices,folderRows,libraryFolders};
    }
    return {create};
})();
if(typeof module!=="undefined")module.exports=EagleSelection;
