using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Accessibility;

// Restrict lookups to Eagle's main grid. No input simulation or host process injection.
// View snapshots contain only geometry and item IDs. Never copy a user's search text.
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

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int ScrollToPoint(IntPtr self, int coordinateType, int x, int y);
    [DllImport("user32")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32")] private static extern bool IsIconic(IntPtr window);

    private static IntPtr Accessible2(IAccessible node)
    {
        var service = node as IServiceProvider;
        var accessible = typeof(IAccessible).GUID;
        var ia2 = new Guid("E89F726E-C4F4-4C19-BB19-B647D7FA8478");
        IntPtr instance;
        if (service == null || service.QueryService(ref accessible, ref ia2, out instance) != 0)
            return IntPtr.Zero;
        return instance;
    }

    private static string Attributes(IAccessible node)
    {
        IntPtr instance = Accessible2(node);
        if (instance == IntPtr.Zero) return "";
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

    private static IEnumerable<IAccessible> Children(IAccessible node, int limit = Int32.MaxValue, int offset = 0)
    {
        int count = Math.Min(limit, node.accChildCount - offset);
        if (count <= 0) return Enumerable.Empty<IAccessible>();
        var children = new object[count];
        int fetched;
        Marshal.ThrowExceptionForHR(AccessibleChildren(node, offset, count, children, out fetched));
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

    private static IAccessible FindPanel(IAccessible node, int depth)
    {
        if (depth > 18) return null;
        string id = Field(Attributes(node),"id");
        if (id == "list-content-panel") return node;
        if (id.Length > 0 && id != "main-app") return null;
        foreach (var child in Children(node))
        {
            if (id == "main-app" && Field(Attributes(child), "id") != "list-content-panel") continue;
            var panel = FindPanel(child, depth + 1);
            if (panel != null) return panel;
        }
        return null;
    }

    private struct Bounds
    {
        public int X, Y, W, H;
        public Bounds(IAccessible node)
        {
            node.accLocation(out X, out Y, out W, out H, 0);
        }
    }

    private static IAccessible ById(IAccessible parent, string id)
    {
        return Children(parent, 24).FirstOrDefault(n => Field(Attributes(n), "id") == id);
    }

    private static bool PlainView(IAccessible panel)
    {
        var bar = Children(panel, 12).FirstOrDefault(n => HasClass(Attributes(n), "toolbar"));
        if (bar == null) return false;
        bool empty = false;
        foreach (var button in Children(bar, 24))
        {
            var attrs = Attributes(button);
            if (HasClass(attrs, "filter-btn") &&
                    Children(button, 6).Any(c => HasClass(Attributes(c), "badge"))) return false;
            if (!HasClass(attrs, "search-wrap")) continue;
            var search = ById(button, "search");
            empty = search != null && HasClass(Attributes(search), "ng-empty") &&
                (Convert.ToInt32(search.get_accState(0)) & 4) == 0; // STATE_SYSTEM_FOCUSED
        }
        return empty;
    }

    private static int ProtectedView()
    {
        Console.WriteLine("protected");
        return 0;
    }

    // The subfolder header scrolls with the grid. Use it as the origin even
    // when the first rows of a virtualized grid have disappeared.
    private static int View(IntPtr window, IAccessible panel, string[] args)
    {
        if (IsIconic(window) || !PlainView(panel)) return ProtectedView();
        var box = ById(panel, "box-container");
        if (box == null) return ProtectedView();
        var header = ById(box, "sub-folder-container");
        var list = ById(box, "box-list");
        if (header == null || list == null) return ProtectedView();
        var groups = Children(header, 8).FirstOrDefault(n => HasClass(Attributes(n), "sub-folder-list"));
        if (groups != null && (groups.accChildCount > 128 ||
                Children(groups, 128).Any(c => HasClass(Attributes(c), "selected")))) return ProtectedView();
        var viewport = new Bounds(box);
        var origin = new Bounds(header);
        int dpi = (int)GetDpiForWindow(window);
        if (viewport.W <= 0 || viewport.H <= 0 || dpi < 48 || origin.H <= 0) return ProtectedView();
        int top = origin.Y - viewport.Y;
        var layout = String.Join("-", window.ToInt64(), viewport.W, viewport.H, dpi);
        var cards = new Dictionary<string, int>();
        var count = list.accChildCount;
        // Read a bounded window near the viewport, not the first page of the library.
        int start = 0;
        if (count > 256 && args[0] == "--view" && top < 0)
        {
            int lo = 0, hi = count;
            while (lo < hi)
            {
                int mid = lo + (hi - lo) / 2;
                var probe = Children(list, 1, mid).FirstOrDefault();
                if (probe == null) return ProtectedView();
                if (new Bounds(probe).Y < viewport.Y) lo = mid + 1;
                else hi = mid;
            }
            start = Math.Max(0, lo - 32);
        }
        if (args[0] == "--restore" && args.Length == 6)
        {
            if (!Int32.TryParse(args[5],out start) || start < 0 || start >= count) return ProtectedView();
        }
        foreach (var node in Children(list, 256, start))
        {
            var id = Field(Attributes(node), "id");
            if (!id.StartsWith("box-", StringComparison.Ordinal) || id.Length <= 4 ||
                !id.Substring(4).All(c => Char.IsLetterOrDigit(c) || c == '-' || c == '_')) continue;
            var rect = new Bounds(node);
            if (rect.H > 0 && rect.W > 0) cards[id.Substring(4)] = rect.Y - viewport.Y;
        }
        if (list.accChildCount != count || new Bounds(header).Y != origin.Y || !PlainView(panel))
            return ProtectedView();
        if (args[0] == "--view")
        {
            if (count > 256 && cards.Count != Math.Min(256,count-start)) return ProtectedView();
            Console.WriteLine("ready {0} {1} {2} {3} {4}", layout, top, viewport.H, count, start);
            foreach (var card in cards) Console.WriteLine("{0} {1}", card.Key, card.Value);
            return 0;
        }
        // Only reposition the same layout, at its reset position, with the
        // same surviving item in it. Cancel if the user has already scrolled.
        int previous, wanted, current;
        if (args.Length != 6 || args[1] != layout || top < 0 || !Int32.TryParse(args[2],out previous) ||
            !Int32.TryParse(args[4],out wanted) || !cards.TryGetValue(args[3],out current))
            return ProtectedView();
        int target = top + wanted - current;
        if (previous >= 0 || target >= top || target < -10000000) return ProtectedView();
        IntPtr instance = Accessible2(header);
        if (instance == IntPtr.Zero) return ProtectedView();
        try
        {
            // IAccessible2::scrollToPoint, parent-relative DIPs. This affects
            // only the grid viewport and does not change the focused control.
            var address = Marshal.ReadIntPtr(Marshal.ReadIntPtr(instance), 33 * IntPtr.Size);
            var scroll = (ScrollToPoint)Marshal.GetDelegateForFunctionPointer(address, typeof(ScrollToPoint));
            int result = scroll(instance, 1, 0, (int)Math.Round(target * 96.0 / dpi));
            Console.WriteLine(result == 0 ? "restored" : "protected");
            return 0;
        }
        finally { Marshal.Release(instance); }
    }

    private static int Run(string[] args)
    {
        bool view = args.Length != 0;
        if (view && args[0] != "--view" && args[0] != "--restore") return 1;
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
        IntPtr main = IntPtr.Zero;
        foreach (var window in windows)
        {
            IAccessible root;
            if (AccessibleObjectFromWindow(window, 0xfffffffc, ref iid, out root) != 0) continue;
            var candidate = view ? FindPanel(root, 0) : FindList(root, 0);
            if (candidate == null) continue;
            if (list != null) return 1;
            list = candidate;
            main = window;
        }
        if (list == null) return 1;
        if (view) return View(main, list, args);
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

    [STAThread] private static int Main(string[] args)
    {
        try { return Run(args); }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }
}
