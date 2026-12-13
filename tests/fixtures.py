"""Generate only synthetic Office and PDF fixtures. No external documents required."""
import random, re, struct, sys, zlib
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
out=Path('tmp')
out.mkdir(exist_ok=True)
source=Path('assets/demo.pptx')

def effect(i, target, mode, preset, node, filt):
    trans='out' if mode=='exit' else 'in'
    return f'''<p:par><p:cTn id="{i}" presetID="{preset}" presetClass="{mode}" presetSubtype="0" fill="hold" nodeType="{node}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:animEffect transition="{trans}" filter="{filt}"><p:cBhvr><p:cTn id="{i+1}" dur="350"/><p:tgtEl><p:spTgt spid="{target}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par>'''

def group(i, content):
    return f'<p:par><p:cTn id="{i}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst>{content}</p:childTnLst></p:cTn></p:par>'

def motion():
    seq=group(3,effect(4,3,'entr',10,'clickEffect','fade'))+group(6,effect(7,4,'entr',22,'clickEffect','wipe(right)')+effect(9,2,'exit',10,'withEffect','fade'))
    timing='<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>'+seq+'</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>'
    with ZipFile(source) as src,ZipFile(out/'motion.pptx','w',ZIP_DEFLATED) as dest:
        for name in src.namelist():
            data=src.read(name)
            if name=='ppt/notesSlides/notesSlide1.xml':
                data=data.replace('开场先'.encode(), '开场 [click] 第二段 [下一步] 第三段，先'.encode())
            if name=='ppt/slides/slide1.xml':
                data=data.replace(b'</p:sld>',timing.encode()+b'</p:sld>')
            if name=='ppt/slides/slide3.xml':
                data=data.replace(b'</p:sld>',timing.encode()+b'</p:sld>')
            if name=='ppt/slides/slide2.xml':
                data=data.replace(b'</p:sld>',b'<p:transition spd="fast"><p:fade/></p:transition></p:sld>')
            dest.writestr(name,data)

def chunk(name,data):
    return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data))

def decks(count,large):
    stem='stress' if large else 'example'
    width,height=(1920,1080) if large else (32,18)
    rand=random.Random(7801)
    rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    with ZipFile(source) as src, ZipFile(out/(stem+'.pptx'),'w') as dest,open(out/(stem+'.pdf'),'wb') as pdf:
        offsets=[0]
        def obj(data):
            offsets.append(pdf.tell())
            pdf.write(('%d 0 obj\n'%(len(offsets)-1)).encode()+data+b'\nendobj\n')
        pdf.write(b'%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')
        obj(b'<< /Type /Catalog /Pages 2 0 R >>')
        refs=' '.join(str(3+i*3)+' 0 R' for i in range(count))
        obj(f'<< /Type /Pages /Count {count} /Kids [{refs}] >>'.encode())
        for n in src.namelist():
            if n.startswith(('ppt/slides/','ppt/notesSlides/')):continue
            data=src.read(n)
            if n=='ppt/presentation.xml':
                sld=''.join(f'<p:sldId id="{255+i}" r:id="pg{i}"/>' for i in range(1,count+1))
                data=re.sub('<p:sldIdLst>.*?</p:sldIdLst>','<p:sldIdLst>'+sld+'</p:sldIdLst>',data.decode()).encode()
            if n=='ppt/_rels/presentation.xml.rels':
                base=re.sub(r'<Relationship [^>]*Type="[^"]*/slide"[^>]*/>','',data.decode())
                rels=''.join(f'<Relationship Id="pg{i}" Type="{rel}/slide" Target="slides/slide{i}.xml"/>' for i in range(1,count+1))
                data=base.replace('</Relationships>',rels+'</Relationships>').encode()
            if n=='[Content_Types].xml':
                extra=''.join(f'<Override PartName="/ppt/{t}s/{t}{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.{t}+xml"/>' for i in range(4,count+1) for t in ['slide','notesSlide'])
                data=data.replace(b'</Types>',extra.encode()+b'</Types>')
            dest.writestr(n,data,ZIP_DEFLATED)
        for i in range(1,count+1):
            nodata=rand.randbytes(width*height*3)
            rows=b''.join(b'\x00'+nodata[k:k+3*width] for k in range(0,len(nodata),3*width))
            payload=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>2I5B',width,height,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(rows,0))+chunk(b'IEND',b'')
            dest.writestr(f'ppt/media/field{i}.png',payload)
            picture=f'<p:pic><p:nvPicPr><p:cNvPr id="7" name="Field {i}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="img"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="7000000" y="750000"/><a:ext cx="4800000" cy="2700000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
            for name in ('ppt/slides/slide1.xml','ppt/notesSlides/notesSlide1.xml','ppt/slides/_rels/slide1.xml.rels','ppt/notesSlides/_rels/notesSlide1.xml.rels'):
                xml=src.read(name).decode().replace('Slide1.xml',f'Slide{i}.xml').replace('/slide1.xml',f'/slide{i}.xml')
                xml=xml.replace('城市夜间观测',f'样本 {i}').replace('开场先介绍选点思路，再讲采集进度。',f'这是第 {i} 页备注。')
                if name.startswith('ppt/slides/_rels/'):
                    xml=xml.replace('</Relationships>',f'<Relationship Id="img" Type="{rel}/image" Target="../media/field{i}.png"/></Relationships>')
                if name.startswith('ppt/slides/slide'):
                    xml=xml.replace('</p:spTree>',picture+'</p:spTree>')
                dest.writestr(name.replace('1.xml',str(i)+'.xml'),xml,ZIP_DEFLATED)
            idx=i*3
            obj(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /XObject << /Img {idx+1} 0 R >> >> /Contents {idx+2} 0 R >>'.encode())
            obj(f'<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length {len(nodata)} >>\nstream\n'.encode()+nodata+b'\nendstream')
            content=f'q 960 0 0 540 0 0 cm /Img Do Q 0 0.4 1 rg 0 0 {i*960//count} 15 re f'.encode()
            obj(f'<< /Length {len(content)} >>\nstream\n'.encode()+content+b'\nendstream')
        xref=pdf.tell()
        pdf.write(f'xref\n0 {len(offsets)}\n0000000000 65535 f \n'.encode())
        for o in offsets[1:]:pdf.write(f'{o:010d} 00000 n \n'.encode())
        pdf.write(f'trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())

motion()
decks(3,False)
if '--large' in sys.argv:decks(90,True)
