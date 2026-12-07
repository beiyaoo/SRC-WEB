 
from pathlib import Path
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen

DEST = Path(__file__).resolve().parents[1] / 'public/assets/fonts'
SEGMENTS = {'0':'abcedf', '2':'abged', '3':'abgcd', '4':'fgbc',
            '5':'afgcd', '6':'afgecd', '8':'abcdefg', '9':'abfgcd'}

def make(weight, thickness, style):
    chars = '0123456789:-'
    names = {c: ('colon' if c == ':' else 'hyphen' if c == '-' else 'digit'+c) for c in chars}
    order = ['.notdef'] + list(names.values())
    outlines, metrics = {}, {}
    for c, name in [(None, '.notdef')] + list(names.items()):
        advance = 360 if c == ':' else 600
        pen = T2CharStringPen(advance, None)
        rectangles = []
        def rect(x1, y1, x2, y2):
            rectangles.append((x1, y1, x2, y2))
        t = thickness
        segments = {
            'a':(30,800-t,530,800), 'g':(30,400-t/2,530,400+t/2), 'd':(30,0,530,t),
            'f':(30,400,30+t,800), 'b':(530-t,400,530,800),
            'e':(30,0,30+t,400), 'c':(530-t,0,530,400),
        }
        if c in SEGMENTS:
            for segment in SEGMENTS[c]: rect(*segments[segment])
        elif c == '1':
            rect(280-t/2,0,280+t/2,800); rect(130,800-t,280+t/2,800); rect(80,0,480,t)
        elif c == '7':
            rect(*segments['a']); rect(*segments['b']); rect(330-t,400-t,530,400); rect(330-t,0,330,400)
        elif c == ':':
            for y in (170,530): rect(180-t/2,y,180+t/2,y+t)
        elif c == '-': rect(80,400-t/2,480,400+t/2)
         
         
        xs = sorted({x for r in rectangles for x in (r[0],r[2])})
        ys = sorted({y for r in rectangles for y in (r[1],r[3])})
        for bottom,top in zip(ys,ys[1:]):
            y = (bottom+top)/2
            start = None
            for i,(left,right) in enumerate(zip(xs,xs[1:])):
                x = (left+right)/2
                filled = any(a <= x <= c and b <= y <= d for a,b,c,d in rectangles)
                if filled and start is None: start = left
                if start is not None and (not filled or i == len(xs)-2):
                    end = left if not filled else right
                    pen.moveTo((start,bottom));pen.lineTo((end,bottom));pen.lineTo((end,top));pen.lineTo((start,top));pen.closePath()
                    start = None
        outlines[name] = pen.getCharString()
        metrics[name] = (advance, 30 if c != ':' else int(180-t/2))
    fb = FontBuilder(1000, isTTF=False)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap({ord(c): name for c,name in names.items()})
    fb.setupCFF('SRCBlockNumerals-'+style, {'FullName':'SRC Block Numerals '+style,'FamilyName':'SRC Block Numerals','Weight':style}, outlines, {})
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=850, descent=-150)
    fb.setupNameTable({'familyName':'SRC Block Numerals','styleName':style,'uniqueFontIdentifier':'SRCBlockNumerals-'+style+'-3.12','fullName':'SRC Block Numerals '+style,'psName':'SRCBlockNumerals-'+style})
    fb.setupOS2(sTypoAscender=850,sTypoDescender=-150,usWinAscent=850,usWinDescent=150,usWeightClass=weight)
    fb.setupPost()
    DEST.mkdir(parents=True,exist_ok=True)
    fb.save(DEST / ('src-block-numerals-'+str(weight)+'.otf'))

for spec in [(400,90,'Regular'),(500,120,'Medium'),(600,150,'SemiBold')]: make(*spec)
print('Built regular, medium and semibold numerals; tabular advances retained.')
