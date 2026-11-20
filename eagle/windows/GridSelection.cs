using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Accessibility;

// Only the folder cards in Eagle's main window participate in this lookup.
internal static class GridSelection
{
    [DllImport("oleacc")]
    private static extern int AccessibleObjectFromWindow(IntPtr window, uint objectId,
        ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IAccessible accessible);

    [DllImport("oleacc")]
    private static extern int AccessibleChildren(IAccessible parent, int start, int count,
        [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 2)] object[] children, out int fetched);

    private delegate bool WindowVisitor(IntPtr window, IntPtr data);
    [DllImport("user32")] private static extern bool EnumWindows(WindowVisitor visit, IntPtr data);
    [DllImport("user32")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder title, int count);

    [ComImport, Guid("6d5140c1-7436-11ce-8034-00aa006009fa"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IServiceProvider
    {
        [PreserveSig] int QueryService(ref Guid service, ref Guid iid, out IntPtr instance);
    }
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetAttributes(IntPtr self, [MarshalAs(UnmanagedType.BStr)] out string attributes);

    private static string Attributes(IAccessible node)
    {
        var service = node as IServiceProvider;
        var accessible = typeof(IAccessible).GUID;
        var ia2 = new Guid("E89F726E-C4F4-4C19-BB19-B647D7FA8478");
        IntPtr instance;
        if (service == null || service.QueryService(ref accessible, ref ia2, out instance) != 0)
            return "";
        try
        {
            // IAccessible2 derives from IAccessible. Slot 45 is its get_attributes method.
            var address = Marshal.ReadIntPtr(Marshal.ReadIntPtr(instance), 45 * IntPtr.Size);
            var read = (GetAttributes)Marshal.GetDelegateForFunctionPointer(address, typeof(GetAttributes));
            string attributes;
            return read(instance, out attributes) == 0 ? attributes ?? "" : "";
        }
        finally { Marshal.Release(instance); }
    }

    private static IEnumerable<IAccessible> Children(IAccessible node)
    {
        int count = node.accChildCount;
        if (count == 0) return Enumerable.Empty<IAccessible>();
        var children = new object[count];
        int fetched;
        Marshal.ThrowExceptionForHR(AccessibleChildren(node, 0, count, children, out fetched));
        return children.Take(fetched).OfType<IAccessible>();
    }

    private static string Field(string attributes, string key)
    {
        string prefix = key + ":";
        var field = attributes.Split(';').FirstOrDefault(f => f.StartsWith(prefix, StringComparison.Ordinal));
        return field == null ? "" : field.Substring(prefix.Length);
    }

    private static bool HasClass(string attributes, string token)
    {
        return Field(attributes, "class").Split(' ').Contains(token);
    }

    private static IAccessible FindList(IAccessible node, int depth)
    {
        if (depth > 18) return null;
        var attributes = Attributes(node);
        if (HasClass(attributes, "sub-folder-list")) return node;
        // Chromium can flatten unnamed containers out of its accessibility tree.
        // Skip other panels and image grids, even in libraries with thousands of items.
        var id = Field(attributes, "id");
        if (id.Length > 0 && id != "main-app" && id != "list-content-panel" &&
            id != "box-container" && id != "sub-folder-container") return null;
        string nextId = id == "main-app" ? "list-content-panel" :
                        id == "list-content-panel" ? "box-container" :
                        id == "box-container" ? "sub-folder-container" : null;
        foreach (var child in Children(node))
        {
            if (nextId != null && Field(Attributes(child), "id") != nextId) continue;
            var found = FindList(child, depth + 1);
            if (found != null) return found;
        }
        return null;
    }

    private static string Label(IAccessible card)
    {
        var label = Children(card).FirstOrDefault(c => HasClass(Attributes(c), "name"));
        if (label == null) return null;
        var name = label.get_accName(0);
        return String.IsNullOrEmpty(name) ? String.Concat(Children(label).Select(c => c.get_accName(0))) : name;
    }

    private static int Run()
    {
        var pids = new HashSet<int>(Process.GetProcessesByName("Eagle").Select(p => p.Id));
        var windows = new List<IntPtr>();
        EnumWindows(delegate(IntPtr handle, IntPtr unused) {
            int pid;
            GetWindowThreadProcessId(handle, out pid);
            if (pids.Contains(pid) && IsWindowVisible(handle))
            {
                var title = new StringBuilder(128);
                GetWindowText(handle, title, title.Capacity);
                if (title.ToString() == "Eagle") windows.Add(handle);
            }
            return true;
        }, IntPtr.Zero);
        var iid = typeof(IAccessible).GUID;
        IAccessible list = null;
        foreach (var window in windows)
        {
            IAccessible root;
            if (AccessibleObjectFromWindow(window, 0xfffffffc, ref iid, out root) != 0) continue;
            var candidate = FindList(root, 0);
            if (candidate == null) continue;
            if (list != null) return 1;
            list = candidate;
        }
        if (list == null) return 1;
        var cards = Children(list).Select(c => new { Node = c, Attributes = Attributes(c) })
            .Where(c => HasClass(c.Attributes, "sub-folder")).ToList();
        if (cards.Count == 0) return 1;
        foreach (var card in cards.Where(c => HasClass(c.Attributes, "selected")))
        {
            var label = Label(card.Node);
            if (String.IsNullOrEmpty(label)) return 1;
            // One UTF-8 label per line, including names containing line breaks.
            Console.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(label)));
        }
        return 0;
    }

    [STAThread] private static int Main()
    {
        try { return Run(); }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }
}
