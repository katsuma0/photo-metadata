"""Write test images stuffed with metadata into the folder given as argv[1]."""
import io, os, sys, zipfile
from PIL import ExifTags, Image, ImageCms, PngImagePlugin
from PIL.TiffImagePlugin import IFDRational as R

XMP = b"""<?xpacket begin="\xef\xbb\xbf" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmp:CreatorTool="SecretEditor 9.1">
<dc:creator><rdf:Seq><rdf:li>Sample Photographer</rdf:li></rdf:Seq></dc:creator>
<dc:subject><rdf:Bag><rdf:li>holiday</rdf:li><rdf:li>beach</rdf:li></rdf:Bag></dc:subject>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>"""

def exif(orientation=1):
    e = Image.Exif()
    e[ExifTags.Base.Make] = "Canon"; e[ExifTags.Base.Model] = "Canon EOS R5"
    e[ExifTags.Base.Software] = "Firmware 1.8.1"; e[ExifTags.Base.Artist] = "Sample Photographer"
    e[ExifTags.Base.Orientation] = orientation; e[ExifTags.Base.DateTime] = "2024:07:14 18:22:05"
    s = e.get_ifd(ExifTags.IFD.Exif)
    s[ExifTags.Base.DateTimeOriginal] = "2024:07:14 18:22:05"; s[ExifTags.Base.BodySerialNumber] = "032021001234"
    s[ExifTags.Base.FNumber] = R(28, 10); s[ExifTags.Base.ExposureTime] = R(1, 250)
    s[ExifTags.Base.ISOSpeedRatings] = 400; s[ExifTags.Base.FocalLength] = R(50, 1); s[ExifTags.Base.LensModel] = "RF24-105mm F4 L IS USM"
    g = e.get_ifd(ExifTags.IFD.GPSInfo)
    g[1] = "N"; g[2] = (R(48, 1), R(51, 1), R(2998, 100)); g[3] = "E"; g[4] = (R(2, 1), R(17, 1), R(4044, 100)); g[5] = b"\x00"; g[6] = R(35, 1)
    return e

def img(w=64, h=32):
    i = Image.new("RGB", (w, h))
    i.putdata([(x * 4 % 256, y * 8 % 256, 120) for y in range(h) for x in range(w)])
    return i

icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()

def save(i, fmt, **kw):
    b = io.BytesIO(); i.save(b, fmt, **kw); return b.getvalue()

def jpeg(o=1, tail=True):
    d = save(img(), "JPEG", exif=exif(o), icc_profile=icc, comment=b"secret comment", quality=90)
    p = b"http://ns.adobe.com/xap/1.0/\x00" + XMP
    d = d[:2] + b"\xff\xe1" + (len(p) + 2).to_bytes(2, "big") + p + d[2:]
    return d + (b"HIDDEN-PAYLOAD" * 10 if tail else b"")

def png():
    info = PngImagePlugin.PngInfo()
    info.add_text("Author", "Sample Photographer"); info.add_itxt("Description", "Taken at my home", lang="en")
    info.add_text("Comment", "zipped text " * 20, zip=True)
    info.add_itxt("XML:com.adobe.xmp", XMP.decode())
    info.add(b"tIME", bytes([0x07, 0xE8, 7, 14, 18, 22, 5]))
    return save(img(), "PNG", pnginfo=info, exif=exif(), icc_profile=icc, dpi=(300, 300))

def gif():
    fr = [img(), img().transpose(Image.Transpose.FLIP_LEFT_RIGHT)]
    return save(fr[0], "GIF", save_all=True, append_images=fr[1:], loop=0, duration=100, comment=b"made at 221B Baker Street")

SVG = b"""<?xml version="1.0"?>
<!-- Created on my laptop -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
 xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
 xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"
 width="10" height="10" inkscape:version="1.3" sodipodi:docname="/home/sample/secret/logo.svg">
<metadata><rdf:RDF><rdf:Description><dc:creator>Sample Photographer</dc:creator></rdf:Description></rdf:RDF></metadata>
<sodipodi:namedview id="nv" inkscape:zoom="2"/>
<title>Logo</title>
<rect width="10" height="10" fill="red" inkscape:label="box"/>
</svg>"""

out = sys.argv[1]; os.makedirs(out, exist_ok=True)
files = {"photo.jpg": jpeg(), "rotated.jpg": jpeg(6, False), "image.png": png(),
         "image.webp": save(img(), "WEBP", exif=exif(), xmp=XMP, icc_profile=icc, quality=90),
         "anim.gif": gif(), "scan.tiff": save(img(), "TIFF", exif=exif(), icc_profile=icc), "logo.svg": SVG,
         "lies.jpg": png(), "clean.png": save(img(), "PNG")}
for n, d in files.items():
    open(os.path.join(out, n), "wb").write(d)
inner = io.BytesIO()
with zipfile.ZipFile(inner, "w") as z: z.writestr("deep.png", files["image.png"])
with zipfile.ZipFile(os.path.join(out, "holiday.zip"), "w") as z:
    for n in ("photo.jpg", "rotated.jpg", "image.webp", "anim.gif", "logo.svg"): z.writestr("holiday/" + n, files[n])
    z.writestr("__MACOSX/._photo.jpg", b"junk"); z.writestr("notes.txt", b"hi"); z.writestr("more.zip", inner.getvalue())
print("wrote", len(files) + 1, "files")
