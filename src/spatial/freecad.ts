import { checkPart, type Part } from './part';

// No user-provided text or executable strings in the macro. Dimensions are
// numeric literals only. The saved document uses native expressions and CSG.
export function freeCadMacro(p: Part) {
  checkPart(p);
  const dims =
    p.kind === 'plate'
      ? {
          BoardWidth: p.width,
          BoardLength: p.length,
          Thickness: p.thickness,
          ...(p.radius ? { CornerRadius: p.radius } : {}),
          ...(p.diameter
            ? {
                DrillDiameter: p.diameter,
                OffsetX: p.cx,
                OffsetY: p.cy,
                ...(p.nx > 1 ? { PitchX: p.px } : {}),
                ...(p.ny > 1 ? { PitchY: p.py } : {}),
              }
            : {}),
        }
      : {
          OuterDiameter: p.diameter,
          AxialLength: p.length,
          ...(p.step ? { EndLength: p.step, EndDiameter: p.end } : {}),
          ...(p.bore ? { BoreDiameter: p.bore } : {}),
        };
  const fields = Object.entries(dims)
    .map(([name, value]) => {
      if (!Number.isFinite(value)) throw Error('无效参数');
      return 'dimension("' + name + '", ' + value + ')';
    })
    .join('\n');
  const head = `# RoomMap 3D | mm | native editable FreeCAD document
# Edit dimensions on Parameters. Change feature counts in RoomMap.
import FreeCAD as App
import Part
doc = App.newDocument("RoomMap")
params = doc.addObject("App::FeaturePython", "Parameters")
def dimension(name, value):
    kind = "App::PropertyDistance" if name.startswith("Offset") else "App::PropertyLength"
    params.addProperty(kind, name, "Dimensions")
    setattr(params, name, value)
${fields}
def bind(obj, prop, expr):
    obj.setExpression(prop, expr)
def position(obj, x, y, z):
    for key, expr in zip("xyz", [x,y,z]):
        bind(obj, "Placement.Base." + key, expr)
def block(dx,dy):
    obj = doc.addObject("Part::Box", "Extrude")
    bind(obj, "Length", dx)
    bind(obj, "Width", dy)
    bind(obj, "Height", "Parameters.Thickness")
    position(obj, "-(" + dx + ")/2", "-(" + dy + ")/2", "0 mm")
    return obj
def cyl(name, radius, height, x="0 mm", y="0 mm", z="0 mm"):
    obj = doc.addObject("Part::Cylinder", name)
    position(obj,x,y,z)
    bind(obj, "Radius", radius)
    bind(obj, "Height", height)
    return obj
def hide(obj):
    if App.GuiUp:
        obj.ViewObject.Visibility = False
def join(parts):
    if len(parts)==1:
        return parts[0]
    obj = doc.addObject("Part::MultiFuse", "Union")
    obj.Shapes = parts
    obj.Refine = True
    for item in parts:
        hide(item)
    return obj
def subtract(base, tool):
    obj = doc.addObject("Part::Cut", "ThroughCut")
    obj.Base, obj.Tool = base, tool
    obj.Refine = True
    hide(base)
    hide(tool)
    return obj
`;
  let body = '';
  if (p.kind === 'plate') {
    body = `w, l, h = "Parameters.BoardWidth", "Parameters.BoardLength", "Parameters.Thickness"
`;
    body += p.radius
      ? `r = "Parameters.CornerRadius"
stock = [block(w + " - 2 * " + r, l), block(w, l + " - 2 * " + r)]
for i in [-1,1]:
    for j in [-1,1]:
        stock.append(cyl("Round", r, h, str(i)+" * ("+w+" / 2 - "+r+")", str(j)+" * ("+l+" / 2 - "+r+")"))
result = join(stock)
`
      : `result = block(w,l)
`;
    if (p.diameter)
      body += `tools = []
for i in range(${p.nx}):
    for j in range(${p.ny}):
        x = "Parameters.OffsetX"${p.nx > 1 ? ' + " + (" + str(i - ' + (p.nx - 1) / 2 + ') + ") * Parameters.PitchX"' : ''}
        y = "Parameters.OffsetY"${p.ny > 1 ? ' + " + (" + str(j - ' + (p.ny - 1) / 2 + ') + ") * Parameters.PitchY"' : ''}
        tools.append(cyl("Drill","Parameters.DrillDiameter / 2",h+" + 2 mm",x,y,"-1 mm"))
if len(tools)>1:
    cutter = doc.addObject("Part::Compound","Pattern")
    cutter.Links = tools
    for tool in tools:
        hide(tool)
else:
    cutter = tools[0]
result = subtract(result, cutter)
`;
  } else {
    body = `height = "Parameters.AxialLength"
base = height${p.step ? ' + " - Parameters.EndLength"' : ''}
result = cyl("Turn","Parameters.OuterDiameter / 2",base)
`;
    if (p.step)
      body += `result = join([result, cyl("Shoulder", "Parameters.EndDiameter / 2", "Parameters.EndLength", z=base)])
`;
    if (p.bore)
      body += `result = subtract(result, cyl("Bore", "Parameters.BoreDiameter / 2", height+" + 2 mm",z="-1 mm"))
`;
  }
  return (
    head +
    body +
    `doc.recompute()
if result.Shape.isNull() or not result.Shape.isValid() or len(result.Shape.Solids) != 1:
    raise ValueError("Invalid mechanical part. Check dimensions.")
if App.GuiUp:
    import FreeCADGui as Gui
    result.ViewObject.Visibility = True
    Gui.activeDocument().activeView().viewAxonometric()
    Gui.activeDocument().activeView().fitAll()
`
  );
}
