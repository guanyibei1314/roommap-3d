import { sections, checkPart, type Part, type Loop } from './part';

// AP214. Share actual edge curves between the end faces and side walls.
// Each full circle is split into two arcs to avoid a periodic seam.
type P = [number, number, number];
export function stepFile(part: Part) {
  const { levels, cuts } = sections(part);
  const rows: string[] = [];
  const add = (s: string) => {
    const id = '#' + (rows.length + 1);
    rows.push(id + '=' + s + ';');
    return id;
  };
  const num = (n: number) => n.toFixed(10).replace(/0+$/, '');
  const list = (a: string[]) => '(' + a.join(',') + ')';
  const point = (v: P) => add("CARTESIAN_POINT(''," + list(v.map(num)) + ')');
  const dir = (v: P) => add("DIRECTION(''," + list(v.map(num)) + ')');
  const up = dir([0, 0, 1]),
    right = dir([1, 0, 0]);
  const axis = (o: P, z = up, x = right) =>
    add("AXIS2_PLACEMENT_3D(''," + point(o) + ',' + z + ',' + x + ')');
  const context = add("APPLICATION_CONTEXT('automotive design')");
  add("APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000," + context + ')');
  const pc = add("PRODUCT_CONTEXT(''," + context + ",'mechanical')");
  const prod = add("PRODUCT('Part','RoomMap','',(" + pc + '))');
  const formation = add("PRODUCT_DEFINITION_FORMATION('',''," + prod + ')');
  const pdc = add("PRODUCT_DEFINITION_CONTEXT('part definition'," + context + ",'design')");
  const definition = add("PRODUCT_DEFINITION('design',''," + formation + ',' + pdc + ')');
  const shape = add("PRODUCT_DEFINITION_SHAPE('',''," + definition + ')');
  const unit = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const rad = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const sr = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const tol = add(
    'UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),' + unit + ",'distance_accuracy_value','')",
  );
  const repCtx = add(
    '(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((' +
      tol +
      '))GLOBAL_UNIT_ASSIGNED_CONTEXT((' +
      unit +
      ',' +
      rad +
      ',' +
      sr +
      "))REPRESENTATION_CONTEXT('','3D'))",
  );
  const faces: string[] = [];
  const vertex = (v: P) => add("VERTEX_POINT(''," + point(v) + ')');
  const edge = (a: string, b: string, curve: string) =>
    add("EDGE_CURVE(''," + a + ',' + b + ',' + curve + ',.T.)');
  const line = (a: string, b: string, origin: P, d: string) =>
    edge(a, b, add("LINE(''," + point(origin) + ',' + add("VECTOR(''," + d + ',1.)') + ')'));
  const oriented = (id: string, plus: boolean) =>
    add("ORIENTED_EDGE('',*,*," + id + ',' + (plus ? '.T.' : '.F.') + ')');
  function bound(edges: string[], inner = false) {
    const loop = add("EDGE_LOOP(''," + list(edges) + ')');
    return add((inner ? 'FACE_BOUND' : 'FACE_OUTER_BOUND') + "(''," + loop + ',.T.)');
  }
  function face(loops: string[], surface: string, sense: boolean) {
    faces.push(add("ADVANCED_FACE(''," + list(loops) + ',' + surface + ',' + (sense ? '.T.' : '.F.') + ')'));
  }
  function side(loop: Loop, z: number, top: number, inside = false) {
    const n = loop.length;
    const vertices = (h: number) => loop.map((s) => vertex([...s.a, h]));
    const low = vertices(z),
      high = vertices(top);
    const pillars = loop.map((s, i) => line(low[i], high[i], [...s.a, z], up));
    const bottom: string[] = [],
      upper: string[] = [];
    loop.forEach(({ a, b, center }, i) => {
      const j = (i + 1) % n;
      const dx = b[0] - a[0],
        dy = b[1] - a[1],
        size = Math.hypot(dx, dy);
      const radius = center ? num(Math.hypot(a[0] - center[0], a[1] - center[1])) : '';
      const tangent = dir([dx / size, dy / size, 0]);
      const ring = (verts: string[], h: number) =>
        center
          ? edge(verts[i], verts[j], add("CIRCLE(''," + axis([...center, h]) + ',' + radius + ')'))
          : line(verts[i], verts[j], [...a, h], tangent);
      const lo = ring(low, z),
        hi = ring(high, top);
      bottom.push(lo);
      upper.push(hi);
      const surface = center
        ? add("CYLINDRICAL_SURFACE(''," + axis([...center, z]) + ',' + radius + ')')
        : add("PLANE(''," + axis([...a, z], dir([dy / size, -dx / size, 0]), tangent) + ')');
      const loopEdges = [
        oriented(lo, !inside),
        oriented(pillars[j], !inside),
        oriented(hi, inside),
        oriented(pillars[i], inside),
      ];
      face([bound(inside ? loopEdges.reverse() : loopEdges)], surface, !inside);
    });
    return { bottom, upper };
  }
  function cap(out: string[], inner: string[][], z: number, top = true) {
    const orient = (a: string[], plus: boolean) =>
      (plus ? a : [...a].reverse()).map((e) => oriented(e, plus));
    face(
      [bound(orient(out, top)), ...inner.map((r) => bound(orient(r, !top), true))],
      add("PLANE(''," + axis([0, 0, z]) + ')'),
      top,
    );
  }
  const h = levels.at(-1)!.top;
  const walls = levels.map((l) => side(l.path, l.z, l.top)),
    holes = cuts.map((l) => side(l, 0, h, true));
  cap(
    walls[0].bottom,
    holes.map((c) => c.bottom),
    0,
    false,
  );
  for (let i = 1; i < walls.length; i++) cap(walls[i - 1].upper, [walls[i].bottom], levels[i].z);
  cap(
    walls.at(-1)!.upper,
    holes.map((c) => c.upper),
    h,
  );
  const shell = add("CLOSED_SHELL(''," + list(faces) + ')');
  const solid = add("MANIFOLD_SOLID_BREP('RoomMap'," + shell + ')');
  const rep = add(
    "ADVANCED_BREP_SHAPE_REPRESENTATION('',(" + axis([0, 0, 0]) + ',' + solid + '),' + repCtx + ')',
  );
  add('SHAPE_DEFINITION_REPRESENTATION(' + shape + ',' + rep + ')');
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('RoomMap model in millimetres'),'2;1');",
    "FILE_NAME('Part.step','" +
      new Date().toISOString().slice(0, 19) +
      "',('RoomMap'),('RoomMap'),'RoomMap','RoomMap','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
    'ENDSEC;',
    'DATA;',
    ...rows,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}
export function scadFile(p: Part) {
  checkPart(p);
  const vars = Object.entries(p)
    .filter(([k]) => k !== 'kind')
    .map(([k, v]) => k + ' = ' + v + ';')
    .join('\n');
  return (
    '// RoomMap 3D | mm | Z up\n$fn = 96;\n' +
    vars +
    '\n' +
    (p.kind === 'plate'
      ? `// X,Y count nx,ny / pitch px,py / pattern centre cx,cy
assert(width > 2*radius && length > 2*radius && thickness > 0);
difference(){
  linear_extrude(height=thickness){
    if(radius>0) offset(r=radius) square([width-2*radius,length-2*radius],center=true);
    else square([width,length],center=true);
  }
  if(diameter>0) for(i=[0:nx-1],j=[0:ny-1])
    translate([cx+(i-(nx-1)/2)*px,cy+(j-(ny-1)/2)*py,-1])
      cylinder(h=thickness+2,d=diameter);
}`
      : `// step is the length of the reduced end, bore is the through diameter
assert(length > step && diameter > bore && (step==0 || (end > bore && end < diameter)));
difference(){
  union(){
    cylinder(h=length-step,d=diameter);
    if(step>0) translate([0,0,length-step]) cylinder(h=step,d=end);
  }
  if(bore>0) translate([0,0,-1]) cylinder(h=length+2,d=bore);
}`) +
    '\n'
  );
}
