"""Private R2 namespace; never issue bearer URLs, so every new request rechecks access."""
import io
import uuid
import zipfile
from pathlib import Path
from django.core.exceptions import ValidationError, ImproperlyConfigured
from django.conf import settings
from django.core.files.base import ContentFile
from dic.memory_storage import PrivateMemoryStorage, validate_photo
from PIL import Image, ImageOps

MAX_SIZE = 20 * 1024 * 1024
MIMES = {'.pdf':'application/pdf','.ppt':'application/vnd.ms-powerpoint',
         '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
         '.jpg':'image/jpeg'}

def checked(upload, kind):
    if not 0 < upload.size <= MAX_SIZE:
        raise ValidationError('Choose a nonempty file up to 20 MiB.')
    ext = Path(upload.name).suffix.lower()
    allowed = ('.pdf',) if kind == 'pdf' else ('.jpg','.jpeg','.png','.webp') if kind == 'cover' else ('.pdf','.ppt','.pptx')
    if ext not in allowed:
        raise ValidationError('Unsupported file format.')
    try:
        upload.seek(0)
        if kind == 'cover':
            validate_photo(upload)
            with Image.open(upload) as src:
                image = ImageOps.exif_transpose(src).convert('RGB')
                image.thumbnail((1000,1000))
                result = io.BytesIO()
                image.save(result,format='JPEG',quality=85)
            return '.jpg', ContentFile(result.getvalue())
        if ext == '.pdf':
            from pypdf import PdfReader
            if upload.read(5) != b'%PDF-':
                raise ValueError
            upload.seek(0)
            reader = PdfReader(upload,strict=True)
            if reader.is_encrypted or not 0 < len(reader.pages) <= 500:
                raise ValueError
            # Fail closed on active content, JavaScript, attachments, actions and forms.
            from pypdf.generic import DictionaryObject, ArrayObject, IndirectObject
            seen = set()
            pending = [reader.trailer]
            forbidden = {'/A','/AA','/OpenAction','/JS','/JavaScript','/Launch','/EmbeddedFiles','/EmbeddedFile','/RichMedia','/AcroForm','/XFA','/URI','/SubmitForm','/GoToR','/Movie','/Sound','/Rendition'}
            while pending:
                obj = pending.pop()
                if isinstance(obj, IndirectObject):
                    key = (obj.idnum,obj.generation)
                    if key in seen: continue
                    seen.add(key)
                    if len(seen)>50000: raise ValueError
                    obj = obj.get_object()
                if isinstance(obj, DictionaryObject):
                    if forbidden.intersection(map(str,obj.keys())) or str(obj.get('/S','')) in forbidden or str(obj.get('/Type','')) in forbidden:
                        raise ValueError
                    pending.extend(obj.values())
                elif isinstance(obj, ArrayObject):
                    pending.extend(obj)
        elif ext == '.pptx':
            with zipfile.ZipFile(upload) as archive:
                files = archive.infolist()
                names = {x.filename for x in files}
                if len(files)>3000 or len(names)!=len(files) or sum(x.file_size for x in files)>100*1024*1024:
                    raise ValueError
                if not {'[Content_Types].xml','ppt/presentation.xml','_rels/.rels'}.issubset(names):
                    raise ValueError
                for member in files:
                    name = member.filename.lower()
                    if name.startswith('/') or '..' in Path(name).parts or '\\' in name or member.flag_bits & 1 or any(v in name for v in ('vbaproject','embeddings/','activex/','oleobject')):
                        raise ValueError
                    if name.endswith(('.rels','.xml')):
                        data = archive.read(member).lower()
                        if b'<!doctype' in data or b'<!entity' in data or b'targetmode="external"' in data or b"targetmode='external'" in data or b'macroenabled' in data:
                            raise ValueError
        else:
            import olefile
            with olefile.OleFileIO(upload,raise_defects=olefile.DEFECT_INCORRECT) as ole:
                if not ole.exists('PowerPoint Document'):
                    raise ValueError
                if any(any(s in part.lower() for s in ('vba','macro','objectpool','ole10native')) for name in ole.listdir() for part in name):
                    raise ValueError
    except Exception:
        raise ValidationError('File could not be verified or contains unsupported active content.') from None
    finally:
        upload.seek(0)
    return ext,upload

class PresentationStorage(PrivateMemoryStorage):
    asset_kind = 'private'
    def _backend(self):
        if getattr(settings,'DIC_PRODUCTION_STORAGE',False):
            if settings.DIC_MEMORY_STORAGE != 's3' or not getattr(settings,'DIC_PRESENTATIONS_PRIVATE_STORAGE_VERIFIED',False):
                raise ImproperlyConfigured('Verified private presentation storage is required.')
        elif not (settings.DEBUG and settings.DIC_MEMORY_STORAGE == 'local'):
            raise ImproperlyConfigured('Private presentation storage is not provisioned.')
        return super()._backend()
    def _client(self):
        import boto3
        from botocore.config import Config
        from dic.storage_configuration import production_storage
        params=production_storage(settings,'private')
        params.pop('bucket')
        return boto3.client('s3',**params,config=Config(signature_version='s3v4',s3={'addressing_style':'path'},connect_timeout=5,read_timeout=30))
    def put(self, upload, kind):
        ext, payload = checked(upload,kind)
        key = 'camp-presentations/'+uuid.uuid4().hex+ext
        backend = self._backend()
        if backend is not None:
            return backend.save(key,payload), payload.size
        self._client().put_object(Bucket=self._bucket(),Key=key,Body=payload,ContentType=MIMES[ext],IfNoneMatch='*')
        self._verify_upload(key,payload.size)
        return key,payload.size
    def remove_uncommitted(self,key):
        # Only keys generated by this feature during the currently failed request.
        if not key.startswith('camp-presentations/') or '/' in key[len('camp-presentations/'):]:
            raise ValidationError('Invalid object key.')
        backend=self._backend()
        if backend is not None: backend.delete(key)
        else: self._client().delete_object(Bucket=self._bucket(),Key=key)
    def download(self,key):
        if not key.startswith('camp-presentations/') or '/' in key[len('camp-presentations/'):]:
            raise ValidationError('Invalid object key.')
        backend=self._backend()
        if backend is not None: return backend.open(key)
        return self._client().get_object(Bucket=self._bucket(), Key=key)['Body']

storage=PresentationStorage()
