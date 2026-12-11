import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCertificateDto } from './dto/create-certificate.dto';
import { UpdateCertificateDto } from './dto/update-certificate.dto';
import { READ_URL_SECONDS, StorageService, UPLOAD_URL_SECONDS } from '../storage/storage.service';

// Task 28 follow-up — one PDF per certificate, stored in Cloudflare R2 the same way tender
// documents are (see tender-documents.service.ts). 50 MB is generous for a scanned certificate.
export const MAX_CERTIFICATE_FILE_BYTES = 50 * 1024 * 1024;
const certificateKey = (tenantId: string, certId: string) => `t/${tenantId}/certificates/${certId}.pdf`;

@Injectable()
export class CertificateService {
  constructor(private prisma: PrismaService, private storage: StorageService) {}

  async create(tenantId: string, companyId: string, dto: CreateCertificateDto) {
    const company = await this.prisma.company.findFirst({
      where: { id: companyId, tenantId },
    });

    if (!company) {
      throw new NotFoundException('Company not found or access denied');
    }

    if (dto.certificateId) {
      const existing = await this.prisma.certificate.findUnique({
        where: { certificateId: dto.certificateId },
      });
      if (existing) {
        throw new ConflictException('Certificate ID already exists');
      }
    }

    const certificateId =
      dto.certificateId || `CERT-${Date.now().toString().slice(-8)}`;

    // Key activity table rows (stored as JSON)
    const keyActivities = (dto.keyActivities ?? []).map((a) => ({
      name: a.name,
      unit: a.unit,
      fiscalYear: a.fiscalYear,
      quantity: a.quantity,
    }));

    // Keep the simple list of activity names too — the qualification engine uses it
    const activityNames = Array.from(
      new Set([...(dto.activities ?? []), ...keyActivities.map((a) => a.name)]),
    );

    return this.prisma.certificate.create({
      data: {
        tenantId,
        companyId,
        certificateId,
        projectName: dto.projectName,
        employerName: dto.employerName,
        contractAmount: dto.contractAmount,
        finalAmount: dto.finalAmount,
        priceAdjustment: dto.priceAdjustment ?? 0,
        fiscalYear: dto.fiscalYear,
        projectType: dto.projectType,
        activities: activityNames,
        keyActivities: keyActivities.length ? keyActivities : undefined,
        verificationStatus: dto.verificationStatus ?? 'unverified',
        completionStatus: dto.completionStatus ?? 'in_progress',
        jvShare: dto.jvShare ?? 100,
        jvName: dto.jvName,
        startDate: dto.startDate ? new Date(dto.startDate) : undefined,
        completionDate: dto.completionDate ? new Date(dto.completionDate) : undefined,
        pdfUrl: dto.pdfUrl,
        outstandingAmount: dto.outstandingAmount,
        isOpenBid: dto.isOpenBid ?? true,
      },
    });
  }

  async update(tenantId: string, id: string, dto: UpdateCertificateDto) {
    const existing = await this.prisma.certificate.findFirst({ where: { id, tenantId } });
    if (!existing) {
      throw new NotFoundException('Certificate not found or access denied');
    }
    if (dto.certificateId && dto.certificateId !== existing.certificateId) {
      const clash = await this.prisma.certificate.findUnique({
        where: { certificateId: dto.certificateId },
      });
      if (clash) throw new ConflictException('Certificate ID already exists');
    }

    const data: any = {};
    const copy = [
      'projectName', 'certificateId', 'employerName', 'contractAmount', 'finalAmount',
      'priceAdjustment', 'fiscalYear', 'projectType', 'verificationStatus',
      'completionStatus', 'jvShare', 'jvName', 'pdfUrl', 'outstandingAmount', 'isOpenBid',
    ] as const;
    for (const k of copy) if ((dto as any)[k] !== undefined) data[k] = (dto as any)[k];
    if (dto.startDate !== undefined) data.startDate = dto.startDate ? new Date(dto.startDate) : null;
    if (dto.completionDate !== undefined) {
      data.completionDate = dto.completionDate ? new Date(dto.completionDate) : null;
    }
    if (dto.keyActivities !== undefined || dto.activities !== undefined) {
      const keyActivities = (dto.keyActivities ?? (existing.keyActivities as any[]) ?? []).map((a: any) => ({
        name: a.name,
        unit: a.unit,
        fiscalYear: a.fiscalYear,
        quantity: a.quantity,
      }));
      data.keyActivities = keyActivities;
      data.activities = Array.from(
        new Set([...(dto.activities ?? []), ...keyActivities.map((a: any) => a.name)]),
      );
    }
    return this.prisma.certificate.update({ where: { id }, data });
  }

  async findAll(tenantId: string, companyId?: string) {
    return this.prisma.certificate.findMany({
      where: {
        tenantId,
        ...(companyId ? { companyId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(tenantId: string, id: string) {
    const certificate = await this.prisma.certificate.findFirst({
      where: { id, tenantId },
      include: { company: true },
    });

    if (!certificate) {
      throw new NotFoundException('Certificate not found or access denied');
    }

    return certificate;
  }

  /** 1 of 3 — the browser asks for a presigned PUT URL for this certificate's one PDF. */
  async startUpload(tenantId: string, id: string, body: any) {
    const cert = await this.findOne(tenantId, id);
    if (!this.storage.enabled()) this.storage.signedUrl('PUT', 'x', 1); // throws the plain "not set up" message
    const size = Number(body?.sizeBytes);
    if (!Number.isInteger(size) || size <= 0) throw new BadRequestException('sizeBytes is required');
    if (size > MAX_CERTIFICATE_FILE_BYTES) throw new BadRequestException(`The file is larger than ${MAX_CERTIFICATE_FILE_BYTES / 1024 / 1024} MB.`);
    const fileName = String(body?.fileName ?? 'certificate.pdf').replace(/[\\/\r\n\t"<>|?*:]+/g, ' ').trim().slice(0, 200) || 'certificate.pdf';
    const key = certificateKey(tenantId, cert.id);
    await this.prisma.certificate.update({ where: { id: cert.id }, data: { fileStorageKey: key, fileStatus: 'PENDING', fileName, fileSizeBytes: size } });
    return { uploadUrl: this.storage.signedUrl('PUT', key, UPLOAD_URL_SECONDS), headers: { 'content-type': 'application/pdf' } };
  }

  /** 2 of 3 — the browser already extracted the PDF's text (pdf.js, client-side) and PUT the file to R2; confirm it landed and save the text. */
  async completeUpload(tenantId: string, id: string, body: any) {
    const cert: any = await this.findOne(tenantId, id);
    if (cert.fileStatus !== 'PENDING' || !cert.fileStorageKey) throw new BadRequestException('This certificate has no upload waiting.');
    const head = await this.storage.head(cert.fileStorageKey);
    if (!head) throw new BadRequestException('The file has not reached storage yet — please upload it again.');
    const ocrText = typeof body?.ocrText === 'string' ? body.ocrText.slice(0, 200000) : null;
    return this.prisma.certificate.update({ where: { id: cert.id }, data: { fileStatus: 'READY', fileSizeBytes: head.size, ocrText } });
  }

  /** 3 of 3 — a short-lived link to view or download the stored PDF. */
  async openFile(tenantId: string, id: string, download = false) {
    const cert: any = await this.findOne(tenantId, id);
    if (cert.fileStatus !== 'READY' || !cert.fileStorageKey) throw new BadRequestException('This certificate has no uploaded file yet.');
    const opt = download ? { downloadAs: cert.fileName ?? 'certificate.pdf' } : { inlineAs: cert.fileName ?? 'certificate.pdf' };
    return { url: this.storage.signedUrl('GET', cert.fileStorageKey, READ_URL_SECONDS, opt), fileName: cert.fileName, expiresInSeconds: READ_URL_SECONDS };
  }

  async remove(tenantId: string, id: string) {
    const result = await this.prisma.certificate.deleteMany({
      where: { id, tenantId },
    });

    if (result.count === 0) {
      throw new NotFoundException('Certificate not found or access denied');
    }

    return { deleted: true, id };
  }
}
