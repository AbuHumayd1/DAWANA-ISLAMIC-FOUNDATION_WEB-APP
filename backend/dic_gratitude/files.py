"""Bounded, validated uploads and private, non-signable object identifiers."""
import hashlib, io, json, os, re, tempfile, subprocess, uuid, zipfile
from pathlib import Path
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.core.files.base import ContentFile
from rest_framework.exceptions import ValidationError
from PIL import Image, ImageOps
from dic.memory_storage import PrivateMemoryStorage

class GratitudeStorage(PrivateMemoryStorage):
    asset_kind = 'private'
    def _backend(self):
        if not getattr(settings,'DIC_GRATITUDE_STORAGE_VERIFIED',False):
            raise ImproperlyConfigured('Private gratitude storage verification required.')
        if not settings.DEBUG and not getattr(settings,'DIC_PRODUCTION_STORAGE',False):
            raise ImproperlyConfigured('Private production storage required.')
        return super()._backend()
    def assert_key(self,key):
        if not re.fullmatch(r'gratitude/[0-9a-f]{32}',key): raise ValueError('Invalid key')
    def put(self,key,data,mime):
        self.assert_key(key)
        backend=self._backend()
        if backend is not None:
            result=backend.save(key,ContentFile(data))
            if result != key: raise ValueError('Object key collision')
        else:
            self._client().put_object(Bucket=self._bucket(),Key=key,Body=data,ContentType=mime,IfNoneMatch='*')
            self._verify_upload(key,len(data))
    def read(self,key):
        self.assert_key(key)
        backend=self._backend()
        if backend is not None: return backend.open(key,'rb')
        return self._client().get_object(Bucket=self._bucket(),Key=key)['Body']
    def remove(self,key):
        self.assert_key(key)
        backend=self._backend()
        if backend is not None: backend.delete(key)
        else: self._client().delete_object(Bucket=self._bucket(),Key=key)

storage=GratitudeStorage()
AUDIO={'.mp3':'audio/mpeg','.m4a':'audio/mp4','.aac':'audio/aac','.wav':'audio/wav','.ogg':'audio/ogg','.webm':'audio/webm'}
DOCUMENT={'.pdf':'application/pdf','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}
IMAGES={'.jpg':'JPEG','.jpeg':'JPEG','.png':'PNG','.webp':'WEBP','.heic':'HEIF','.heif':'HEIF'}

def validate(upload,kind,config):
    if not upload or not 0 < upload.size <= config.max_mb*1024*1024: raise ValidationError('File exceeds the allowed size or is empty.')
    suffix=Path(upload.name).suffix.lower()
    data=upload.read(config.max_mb*1024*1024+1)
    if len(data)>config.max_mb*1024*1024: raise ValidationError('File too large.')
    try:
        if kind=='document':
            if suffix not in DOCUMENT: raise ValueError()
            mime=DOCUMENT[suffix]
            if suffix=='.pdf':
                if not data.startswith(b'%PDF-') or b'%%EOF' not in data[-2048:]: raise ValueError()
                from pypdf import PdfReader
                from pypdf.errors import PdfReadError
                try:
                    reader=PdfReader(io.BytesIO(data),strict=True)
                    if reader.is_encrypted or not 1<=len(reader.pages)<=150:raise ValueError()
                    root=reader.trailer['/Root']
                    if any(k in root for k in ('/OpenAction','/AA','/AcroForm','/Names')):raise ValueError()
                    for page in reader.pages:
                        if '/AA' in page or '/Annots' in page:raise ValueError()
                except (PdfReadError,RecursionError,TypeError,IndexError):raise ValueError() from None
            elif suffix=='.doc':
                if not data.startswith(bytes.fromhex('d0cf11e0a1b11ae1')): raise ValueError()
                import olefile
                with olefile.OleFileIO(io.BytesIO(data)) as ole:
                    if not ole.exists('WordDocument') or any(any(x.lower() in ('vba','macros','objectpool') for x in name) for name in ole.listdir()):raise ValueError()
            else:
                with zipfile.ZipFile(io.BytesIO(data)) as z:
                    names=z.namelist()
                    if len(names)>1000 or sum(x.file_size for x in z.infolist())>100*1024*1024 or not {'[Content_Types].xml','word/document.xml'}<=set(names): raise ValueError()
                    if any('vbaproject' in n.lower() or '/embeddings/' in n.lower() for n in names): raise ValueError()
        elif kind=='handwritten':
            if suffix not in IMAGES: raise ValueError()
            if suffix in ('.heic','.heif'):
                from pillow_heif import register_heif_opener
                register_heif_opener()
            with Image.open(io.BytesIO(data)) as image:
                if image.format!=IMAGES[suffix] or image.width*image.height>25_000_000 or getattr(image,'n_frames',1)!=1: raise ValueError()
                image.verify()
            with Image.open(io.BytesIO(data)) as image:
                image=ImageOps.exif_transpose(image).convert('RGB'); image.thumbnail((3000,3000))
                out=io.BytesIO(); image.save(out,format='JPEG',quality=93)
                data=out.getvalue(); mime='image/jpeg';suffix='.jpg'
        elif kind=='audio':
            if suffix not in AUDIO: raise ValueError()
            mime=AUDIO[suffix]
            with tempfile.NamedTemporaryFile(suffix=suffix) as temp:
                temp.write(data);temp.flush()
                result=subprocess.run([getattr(settings,'DIC_FFPROBE_BINARY','ffprobe'),'-v','error','-protocol_whitelist','file','-show_entries','stream=codec_type:format=duration,format_name','-of','json',temp.name],capture_output=True,check=True,timeout=15)
                meta=json.loads(result.stdout)
                duration=float(meta['format']['duration'])
                if not 0<duration<=config.max_audio_seconds or not meta.get('streams') or any(s['codec_type']!='audio' for s in meta['streams']): raise ValueError()
                allowed={'.wav':'wav','.mp3':'mp3','.m4a':'mov','.aac':'aac','.ogg':'ogg','.webm':'webm'}
                if allowed[suffix] not in meta['format']['format_name'].split(','): raise ValueError()
        else: raise ValueError()
    except (ValueError,KeyError,ImportError,OSError,zipfile.BadZipFile,subprocess.SubprocessError,Image.DecompressionBombError):
        raise ValidationError('Unsupported, malformed or unsafe file, or audio exceeds the duration limit.') from None
    if len(data)>config.max_mb*1024*1024: raise ValidationError('Processed file exceeds the allowed size.')
    return data,mime,'story'+suffix,hashlib.sha256(data).hexdigest()
