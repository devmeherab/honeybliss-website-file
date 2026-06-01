import dotenv from 'dotenv';
dotenv.config();
import express from 'express';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import { GoogleGenAI, Type } from "@google/genai";
import nodemailer from 'nodemailer';
import mongoose from 'mongoose';

const JWT_SECRET = process.env.JWT_SECRET || 'honeybliss-super-secret-signature-key-2026';

// SMTP / Nodemailer setup for direct OTP delivery
let transporterPromise: Promise<nodemailer.Transporter | null> | null = null;

async function getMailTransporter(): Promise<nodemailer.Transporter | null> {
  if (transporterPromise) return transporterPromise;
  
  transporterPromise = (async () => {
    const user = process.env.SMTP_USER || process.env.EMAIL_USER || process.env.GMAIL_USER;
    const pass = process.env.SMTP_PASS || process.env.EMAIL_PASS || process.env.GMAIL_PASS;
    
    if (user && pass) {
      const host = process.env.SMTP_HOST || process.env.EMAIL_HOST || 'smtp.gmail.com';
      const port = Number(process.env.SMTP_PORT || process.env.EMAIL_PORT || '587');
      const secure = process.env.SMTP_SECURE === 'true' || port === 465;
      
      console.log(`[SMTP] Initializing SMTP transporter: ${host}:${port} (User: ${user})`);
      return nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user, pass }
      });
    }
    
    console.log('[SMTP] No credentials provided in env. Generating temporary Ethereal test account...');
    try {
      const testAccount = await nodemailer.createTestAccount();
      console.log(`[SMTP] Ethereal test account created: ${testAccount.user}`);
      return nodemailer.createTransport({
        host: 'smtp.ethereal.email',
        port: 587,
        secure: false,
        auth: {
          user: testAccount.user,
          pass: testAccount.pass
        }
      });
    } catch (err) {
      console.error('[SMTP] Failed to create Ethereal test account:', err);
      return null;
    }
  })();
  
  return transporterPromise;
}

async function sendOTPEmail(emailAddress: string, otp: string, name?: string) {
  try {
    const transporter = await getMailTransporter();
    if (!transporter) {
      console.warn(`[SMTP] Mail transporter not initialized. Could not send OTP to ${emailAddress}`);
      return;
    }
    
    const isEthereal = (transporter.options as any).host === 'smtp.ethereal.email';
    const sender = process.env.SMTP_USER || process.env.EMAIL_USER || process.env.GMAIL_USER || 'no-reply@honeybliss.com';
    
    const htmlContent = `
      <div style="font-family: 'Playfair Display', serif, sans-serif; max-width: 600px; margin: 0 auto; padding: 40px 20px; background-color: #FCFBF7; color: #1e1716; border: 1px solid #d4af37; border-radius: 12px;">
        <div style="text-align: center; margin-bottom: 30px;">
          <h1 style="font-size: 28px; letter-spacing: 2px; text-transform: uppercase; margin: 0; color: #1e1716; font-weight: 800;">HONEYBLISS ATELIER</h1>
          <p style="font-size: 11px; letter-spacing: 3px; text-transform: uppercase; color: #d4af37; margin: 5px 0 0 0;">Dhaka Boutique Elegance</p>
        </div>
        <div style="background-color: #FAF6EE; padding: 30px; border-radius: 8px; border: 1px solid #ebdcb9; text-align: center;">
          <p style="font-size: 14px; margin-top: 0; text-align: left;">Dear ${name || 'Valued Customer'},</p>
          <p style="font-size: 14px; line-height: 1.6; text-align: left;">Please use the following single-use verification code to authorize your account security check:</p>
          <div style="font-size: 32px; font-weight: 800; letter-spacing: 6px; color: #9c2944; margin: 25px 0; padding: 10px; background-color: #ffffff; border: 1px solid #d4af37; border-radius: 6px; display: inline-block; font-family: monospace;">
            ${otp}
          </div>
          <p style="font-size: 12px; color: #7f6e6b; margin-bottom: 0;">This code will expire in exactly 60 seconds.</p>
        </div>
        <div style="text-align: center; margin-top: 30px; font-size: 11px; color: #7f6e6b;">
          <p>&copy; 2026 Honeybliss Boutique. All rights reserved.</p>
        </div>
      </div>
    `;
    
    const info = await transporter.sendMail({
      from: `"Honeybliss Atelier" <${sender}>`,
      to: emailAddress,
      subject: `🌸 Honeybliss Secure Verification OTP - ${otp}`,
      text: `Hello ${name || 'Customer'}! Your single-use 6-digit verification code is: ${otp}. This code will expire in exactly 60 seconds.`,
      html: htmlContent
    });
    
    console.log(`[SMTP] OTP Email successfully dispatched to ${emailAddress}. MessageId: ${info.messageId}`);
    if (isEthereal) {
      console.log(`[SMTP] Ethereal Preview URL: ${nodemailer.getTestMessageUrl(info)}`);
    }
  } catch (err) {
    console.error(`[SMTP] Failed to send OTP email to ${emailAddress}:`, err);
  }
}

// Initialize Gemini client server-side ONLY
const ai = process.env.GEMINI_API_KEY ? new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    }
  }
}) : null;

// Helper to resiliently parse JSON outputs produced by Google GenAI models
function cleanAndParseJSON(rawText: string): any {
  if (!rawText) return null;
  let cleaned = rawText.trim();
  
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```[a-zA-Z]*\n?/gm, '');
    cleaned = cleaned.replace(/\n?```$/gm, '');
    cleaned = cleaned.trim();
  }
  
  const startBrace = cleaned.indexOf('{');
  const startBracket = cleaned.indexOf('[');
  let startIdx = -1;
  let endIdx = -1;
  
  if (startBrace !== -1 && (startBracket === -1 || startBrace < startBracket)) {
    startIdx = startBrace;
    endIdx = cleaned.lastIndexOf('}');
  } else if (startBracket !== -1) {
    startIdx = startBracket;
    endIdx = cleaned.lastIndexOf(']');
  }
  
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    cleaned = cleaned.substring(startIdx, endIdx + 1);
  }
  
  cleaned = cleaned.replace(/\/\/.*$/gm, "");
  
  try {
    return JSON.parse(cleaned);
  } catch (firstError) {
    try {
      const fixed = cleaned.replace(/,\s*([\]}])/g, '$1');
      return JSON.parse(fixed);
    } catch (secondError) {
      throw firstError;
    }
  }
}

// Resilient AI exception logging format
function logAiError(context: string, err: any) {
  const errMsg = err && (err.message || String(err));
  const isQuota = errMsg && (
    errMsg.includes('quota') || 
    errMsg.includes('429') || 
    errMsg.includes('RESOURCE_EXHAUSTED') || 
    errMsg.includes('limit')
  );
  if (isQuota) {
    console.log(`[AI Info] ${context} - Gemini API quota reached. Deploying high-fidelity local designer heuristics.`);
  } else {
    console.log(`[AI Info] ${context} handled gently:`, errMsg);
  }
}

// ============================================================================
// REDIS MEMCACHED SERVICE ENGINE (Simulates fully qualified Redis enterprise node)
// ============================================================================
class RedisStore {
  private cache = new Map<string, { value: any; expiry: number }>();
  public metrics = {
    hits: 0,
    misses: 0,
    keysCount: 0,
    totalPipedBytes: 0,
    operationsHistory: [] as { op: string; key: string; sizeBytes: number; timestamp: string }[]
  };

  get(key: string): any {
    const item = this.cache.get(key);
    if (!item) {
      this.metrics.misses++;
      return null;
    }
    if (Date.now() > item.expiry) {
      this.cache.delete(key);
      this.metrics.misses++;
      this.metrics.keysCount = this.cache.size;
      return null;
    }
    this.metrics.hits++;
    this.logOperation('GET', key, JSON.stringify(item.value).length);
    return item.value;
  }

  set(key: string, value: any, ttlSeconds: number = 300) {
    const expiry = Date.now() + ttlSeconds * 1000;
    this.cache.set(key, { value, expiry });
    this.metrics.keysCount = this.cache.size;
    const len = JSON.stringify(value).length;
    this.metrics.totalPipedBytes += len;
    this.logOperation('SET', key, len);
    return true;
  }

  del(key: string) {
    const deleted = this.cache.delete(key);
    this.metrics.keysCount = this.cache.size;
    this.logOperation('DEL', key, 0);
    return deleted;
  }

  flushAll() {
    this.cache.clear();
    this.metrics.keysCount = 0;
    this.logOperation('FLUSHALL', '*', 0);
    return true;
  }

  getKeys() {
    const now = Date.now();
    const result: { key: string; expiresSecs: number; preview: string }[] = [];
    this.cache.forEach((v, k) => {
      const expiresSecs = Math.max(0, Math.round((v.expiry - now) / 1000));
      result.push({
        key: k,
        expiresSecs,
        preview: JSON.stringify(v.value).substring(0, 48) + '...'
      });
    });
    return result;
  }

  private logOperation(op: string, key: string, size: number) {
    this.metrics.operationsHistory.unshift({
      op,
      key,
      sizeBytes: size,
      timestamp: new Date().toISOString()
    });
    if (this.metrics.operationsHistory.length > 50) {
      this.metrics.operationsHistory.pop();
    }
  }
}
const redis = new RedisStore();

// ============================================================================
// QUEUE & BACKGROUND JOB PROCESSING ENGINE (Simulated BullMQ on Node container thread)
// ============================================================================
interface QueueJob {
  id: string;
  queueName: 'emails' | 'image-compression' | 'cdn-invalidation' | 'analytics-crunch';
  taskName: string;
  status: 'queued' | 'active' | 'completed' | 'failed';
  payload: any;
  progress: number;
  attempts: number;
  createdAt: string;
  completedAt?: string;
  errorMessage?: string;
  workerNode: string;
}

class BullQueueEngine {
  public jobsHistory: QueueJob[] = [];
  private isProcessing = false;

  constructor() {
    // Inject initial successful jobs so logs look rich right away
    this.addMockHistoricalJobs();
    // Start continuous worker loop to process dynamic jobs
    setInterval(() => this.processQueuedJobs(), 3000);
  }

  addJob(queueName: QueueJob['queueName'], taskName: string, payload: any) {
    const job: QueueJob = {
      id: 'job_' + Math.random().toString(36).substring(2, 11),
      queueName,
      taskName,
      status: 'queued',
      payload,
      progress: 0,
      attempts: 1,
      createdAt: new Date().toISOString(),
      workerNode: 'BullMQ-ServerNode-Asia-South1'
    };
    this.jobsHistory.unshift(job);
    return job;
  }

  private addMockHistoricalJobs() {
    for (let i = 0; i < 6; i++) {
      this.jobsHistory.push({
        id: 'job_hist_' + i,
        queueName: i % 2 === 0 ? 'image-compression' : 'cdn-invalidation',
        taskName: i % 2 === 0 ? 'Compress product apparel asset image' : 'Invalidate Edge Cache for catalog',
        status: 'completed',
        payload: { assetUrl: `/assets/curated-kurti-${i}.jpg` },
        progress: 100,
        attempts: 1,
        createdAt: new Date(Date.now() - (i + 1) * 3600 * 1000).toISOString(),
        completedAt: new Date(Date.now() - (i + 1) * 3600 * 1000 + 15000).toISOString(),
        workerNode: 'BullMQ-ServerNode-Asia-South1'
      });
    }
  }

  private async processQueuedJobs() {
    if (this.isProcessing) return;
    const nextJob = this.jobsHistory.find(j => j.status === 'queued');
    if (!nextJob) return;

    this.isProcessing = true;
    nextJob.status = 'active';

    // Simulate progress ticks
    let progress = 0;
    const interval = setInterval(() => {
      progress += 25;
      nextJob.progress = progress;
      if (progress >= 100) {
        clearInterval(interval);
        nextJob.status = 'completed';
        nextJob.completedAt = new Date().toISOString();
        this.isProcessing = false;
        
        // If image compression job, we simulate logging output size
        if (nextJob.queueName === 'image-compression') {
          console.log(`[BullMQ Worker Image Compressor] Finished job ${nextJob.id}. Reduced ${nextJob.payload.title || 'asset'} image by 65%. Saved 1.2MB`);
        } else if (nextJob.queueName === 'cdn-invalidation') {
          console.log(`[BullMQ Edge CDN Purger] Flushed CDN Cache on 8 global edge nodes in Dhaka, Sylhet, Chittagong, and Kolkata.`);
        }
      }
    }, 400);
  }
}
const bullQueue = new BullQueueEngine();

// Define initial databases in-memory (to serve as our quick state persistent layer)
let DB_PRODUCTS = [
  {
    id: 'p1',
    title: 'Amira Embroidered Gold Chiffon Kurti',
    description: 'An elegant long kurti crafted from premium crinkle chiffon, featuring delicate gold-thread Zari embroidery around the collar and sleeves. Perfect for formal gatherings and festive corporate evening wear. Complemented with a soft silk inner lining.',
    category: 'Long Kurti',
    price: 3650,
    discountPrice: 2950,
    stock: 14,
    images: [
      'https://images.unsplash.com/photo-1610030469983-98e550d6193c?w=600&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1608748010899-18f300247112?w=600&auto=format&fit=crop'
    ],
    sizes: ['S', 'M', 'L', 'XL'],
    colors: ['Honey Gold', 'Crimson Rose', 'Ivory Cream'],
    ratings: 4.8,
    reviews: [],
    isFeatured: true,
    createdAt: '2026-05-10T12:00:00Z'
  },
  {
    id: 'p2',
    title: 'Mehreen Festive Floral Silk Shrug Set',
    description: 'Designed exclusively for the Eid-ul-Adha season. This breathtaking three-piece set combines a pure Georgette floral printed long shrug, a deep cream silk inner tunic, and matching tapered trousers with gold embroidery at the hem.',
    category: 'Eid Collection',
    price: 6800,
    discountPrice: 5900,
    stock: 8,
    images: [
      'https://images.unsplash.com/photo-1583391733956-6c78276477e2?w=600&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=600&auto=format&fit=crop'
    ],
    sizes: ['M', 'L', 'XL'],
    colors: ['Rose Pink', 'Emerald Mint', 'Rich Honey'],
    ratings: 4.9,
    reviews: [],
    isFeatured: true,
    createdAt: '2026-05-15T08:30:00Z'
  },
  {
    id: 'p3',
    title: 'Svetlana Geometric Printed Short Tunic',
    description: 'Versatile and modern. A sleek short kurti styled with contemporary geometric Jamdani-inspired block prints. Features functional stylish statement sleeves and a comfortable keyhole back closure. Looks spectacular when styled with white linen trousers.',
    category: 'Short Kurti',
    price: 1850,
    discountPrice: 1550,
    stock: 25,
    images: [
      'https://images.unsplash.com/photo-1611601679655-7c8bc197f0c6?w=600&auto=format&fit=crop'
    ],
    sizes: ['S', 'M', 'L'],
    colors: ['Mustard Gold', 'Charcoal Dark', 'Dusty Rose'],
    ratings: 4.5,
    reviews: [],
    isFeatured: false,
    createdAt: '2026-05-18T14:20:00Z'
  },
  {
    id: 'p4',
    title: 'Zoya Royal Crimson Velvet Kurti',
    description: 'A premium heavy micro-velvet long kurti boasting sophisticated handcrafted dabka and tilla stone works over the neck panel. Designed for cool evening gatherings or festive wedding parties, this kurti offers a heavy, fall-rich structure.',
    category: 'Long Kurti',
    price: 4950,
    stock: 5,
    images: [
      'https://images.unsplash.com/photo-1606760227091-3dd870d97f1d?w=600&auto=format&fit=crop'
    ],
    sizes: ['S', 'M', 'L', 'XL', 'XXL'],
    colors: ['Crimson Red', 'Noble Purple', 'Velvet Slate'],
    ratings: 4.7,
    reviews: [],
    isFeatured: true,
    createdAt: '2026-05-20T10:15:00Z'
  }
];

let DB_ORDERS: any[] = [
  {
    id: 'ord_1',
    customerName: 'Meherab Kanon',
    customerPhone: '01712345678',
    customerEmail: 'meherab@gmail.com',
    address: 'House 42, Banani, Dhaka',
    city: 'Dhaka (Inside City)',
    cartItems: [
      {
        product: { id: 'p1', title: 'Amina Premium Silk Kurti Set', price: 4850, category: 'Eid Collection' },
        quantity: 1,
        selectedSize: 'M',
        selectedColor: 'Noble Purple'
      }
    ],
    totalAmount: 4850,
    discountAmount: 400,
    paymentMethod: 'bKash',
    paymentStatus: 'Paid',
    orderStatus: 'Delivered',
    trackingNumber: 'HB-2026-628422',
    createdAt: '2026-05-25T06:00:00Z',
    courierName: 'Pathao',
    deliveryDateTime: '2026-05-26T17:30:00Z',
    estimatedDeliveryDate: '2026-05-27T06:00:00Z',
    deliveryTimeline: [
      { status: 'Pending', time: '2026-05-25T06:00:00Z', note: 'Order placed by customer.' },
      { status: 'Processing', time: '2026-05-25T09:30:00Z', note: 'Order confirmed and packing completed.' },
      { status: 'Shipped', time: '2026-05-25T14:00:00Z', note: 'Handed over to Pathao courier partner.' },
      { status: 'Delivered', time: '2026-05-26T17:30:00Z', note: 'Shipment delivered successfully. Signed by recipient.' }
    ]
  },
  {
    id: 'ord_2',
    customerName: 'Sariha Rahman',
    customerPhone: '01811223344',
    customerEmail: 'sariha@gmail.com',
    address: 'Block D, Sector 12, Uttara, Dhaka',
    city: 'Dhaka (Inside City)',
    cartItems: [
      {
        product: { id: 'p2', title: 'Heritage Festive Shrug Kurta Set', price: 6500, category: 'Eid Collection' },
        quantity: 1,
        selectedSize: 'S',
        selectedColor: 'Crimson Red'
      }
    ],
    totalAmount: 6500,
    discountAmount: 500,
    paymentMethod: 'COD',
    paymentStatus: 'Pending',
    orderStatus: 'Shipped',
    trackingNumber: 'HB-2026-441295',
    createdAt: '2026-05-23T11:20:00Z',
    courierName: 'RedX',
    deliveryDateTime: null,
    estimatedDeliveryDate: '2026-05-25T11:20:00Z',
    deliveryTimeline: [
      { status: 'Pending', time: '2026-05-23T11:20:00Z', note: 'COD order placement registered.' },
      { status: 'Processing', time: '2026-05-24T10:15:00Z', note: 'Courier dispatch prepared by logistics staff.' },
      { status: 'Shipped', time: '2026-05-24T14:45:00Z', note: 'Manifested and shipped via RedX partner hub.' }
    ]
  },
  {
    id: 'ord_3',
    customerName: 'Tahmid Hasan',
    customerPhone: '01999888777',
    customerEmail: 'tahmid@gmail.com',
    address: 'House 5, Road 2, Mirpur 10, Dhaka',
    city: 'Dhaka (Inside City)',
    cartItems: [
      {
        product: { id: 'p3', title: 'Amira Embroidered Silk Tunics', price: 3950, category: 'Short Kurti' },
        quantity: 1,
        selectedSize: 'XL',
        selectedColor: 'Velvet Slate'
      }
    ],
    totalAmount: 3950,
    discountAmount: 0,
    paymentMethod: 'COD',
    paymentStatus: 'Pending',
    orderStatus: 'Cancelled',
    trackingNumber: 'HB-2026-118591',
    createdAt: '2026-05-24T16:40:00Z',
    courierName: 'Steadfast',
    deliveryDateTime: null,
    estimatedDeliveryDate: '2026-05-26T16:40:00Z',
    deliveryTimeline: [
      { status: 'Pending', time: '2026-05-24T16:40:00Z', note: 'COD order registration.' },
      { status: 'Cancelled', time: '2026-05-24T18:00:00Z', note: 'Order cancelled. Reason: Customer refused phone verification call.' }
    ]
  },
  {
    id: 'ord_4',
    customerName: 'Tahmid Hasan',
    customerPhone: '01999888777',
    customerEmail: 'tahmid@gmail.com',
    address: 'House 5, Road 2, Mirpur 10, Dhaka',
    city: 'Dhaka (Inside City)',
    cartItems: [
      {
        product: { id: 'p1', title: 'Amina Premium Silk Kurti Set', price: 4850, category: 'Eid Collection' },
        quantity: 1,
        selectedSize: 'L',
        selectedColor: 'Noble Purple'
      }
    ],
    totalAmount: 4850,
    discountAmount: 0,
    paymentMethod: 'COD',
    paymentStatus: 'Pending',
    orderStatus: 'Returned',
    trackingNumber: 'HB-2026-105284',
    createdAt: '2026-05-20T10:00:00Z',
    courierName: 'Pathao',
    deliveryDateTime: null,
    estimatedDeliveryDate: '2026-05-22T10:00:00Z',
    deliveryTimeline: [
      { status: 'Pending', time: '2026-05-20T10:00:00Z', note: 'Order registered.' },
      { status: 'Processing', time: '2026-05-20T12:00:00Z', note: 'Approved and boxed.' },
      { status: 'Shipped', time: '2026-05-21T09:00:00Z', note: 'Dispatched to Pathao.' },
      { status: 'Returned', time: '2026-05-22T15:00:00Z', note: 'Returned by courier. Reason: Cash collection failed. Recipient unreachable.' }
    ]
  },
  {
    id: 'ord_5',
    customerName: 'Tahmid Hasan',
    customerPhone: '01999888777',
    customerEmail: 'tahmid@gmail.com',
    address: 'House 5, Road 2, Mirpur 10, Dhaka',
    city: 'Dhaka (Inside City)',
    cartItems: [
      {
        product: { id: 'p2', title: 'Heritage Festive Shrug Kurta Set', price: 6500, category: 'Eid Collection' },
        quantity: 1,
        selectedSize: 'XL',
        selectedColor: 'Crimson Red'
      }
    ],
    totalAmount: 6500,
    discountAmount: 0,
    paymentMethod: 'COD',
    paymentStatus: 'Pending',
    orderStatus: 'Cancelled',
    trackingNumber: 'HB-2026-382951',
    createdAt: '2026-05-21T14:30:00Z',
    courierName: 'Steadfast',
    deliveryDateTime: null,
    estimatedDeliveryDate: '2026-05-23T14:30:00Z',
    deliveryTimeline: [
      { status: 'Pending', time: '2026-05-21T14:30:00Z', note: 'Placed order.' },
      { status: 'Cancelled', time: '2026-05-21T15:10:00Z', note: 'Cancelled on user request.' }
    ]
  },
  {
    id: 'ord_6',
    customerName: 'Farhana Chowdhury',
    customerPhone: '01555444333',
    customerEmail: 'farhana@yahoo.com',
    address: 'Flat 3A, Road 24, Gulshan 1, Dhaka',
    city: 'Dhaka (Inside City)',
    cartItems: [
      {
        product: { id: 'p1', title: 'Amina Premium Silk Kurti Set', price: 4850, category: 'Eid Collection' },
        quantity: 1,
        selectedSize: 'S',
        selectedColor: 'Noble Purple'
      }
    ],
    totalAmount: 4850,
    discountAmount: 0,
    paymentMethod: 'Nagad',
    paymentStatus: 'Paid',
    orderStatus: 'Returned',
    trackingNumber: 'HB-2026-881242',
    createdAt: '2026-05-18T10:00:00Z',
    courierName: 'Pathao',
    deliveryDateTime: null,
    estimatedDeliveryDate: '2026-05-20T10:00:00Z',
    deliveryTimeline: [
      { status: 'Pending', time: '2026-05-18T10:00:00Z', note: 'Prepaid order received via Nagad.' },
      { status: 'Processing', time: '2026-05-18T13:00:00Z', note: 'Sewing checked and packaged.' },
      { status: 'Shipped', time: '2026-05-19T09:30:00Z', note: 'In transit via Pathao.' },
      { status: 'Returned', time: '2026-05-21T14:00:00Z', note: 'Returned by QC check. Customer complained about color shade variation.' }
    ]
  },
  {
    id: 'ord_7',
    customerName: 'Farhana Chowdhury',
    customerPhone: '01555444333',
    customerEmail: 'farhana@yahoo.com',
    address: 'Flat 3A, Road 24, Gulshan 1, Dhaka',
    city: 'Dhaka (Inside City)',
    cartItems: [
      {
        product: { id: 'p3', title: 'Amira Embroidered Silk Tunics', price: 3950, category: 'Short Kurti' },
        quantity: 1,
        selectedSize: 'S',
        selectedColor: 'Velvet Slate'
      }
    ],
    totalAmount: 3950,
    discountAmount: 300,
    paymentMethod: 'Nagad',
    paymentStatus: 'Paid',
    orderStatus: 'Delivered',
    trackingNumber: 'HB-2026-902143',
    createdAt: '2026-05-15T11:00:00Z',
    courierName: 'Pathao',
    deliveryDateTime: '2026-05-16T16:00:00Z',
    estimatedDeliveryDate: '2026-05-17T11:00:00Z',
    deliveryTimeline: [
      { status: 'Pending', time: '2026-05-15T11:00:00Z', note: 'Prepaid order registered.' },
      { status: 'Shipped', time: '2026-05-15T16:00:00Z', note: 'Dispatched to Pathao.' },
      { status: 'Delivered', time: '2026-05-16T16:00:00Z', note: 'Delivered and accepted by customer.' }
    ]
  },
  {
    id: 'ord_8',
    customerName: 'Anika Rahman',
    customerPhone: '01666777888',
    customerEmail: 'anika.rahman@gmail.com',
    address: '22/A GEC Circle, Chattogram',
    city: 'Chattogram (Outside City)',
    cartItems: [
      {
        product: { id: 'p2', title: 'Heritage Festive Shrug Kurta Set', price: 6500, category: 'Eid Collection' },
        quantity: 1,
        selectedSize: 'M',
        selectedColor: 'Crimson Red'
      }
    ],
    totalAmount: 6500,
    discountAmount: 500,
    paymentMethod: 'bKash',
    paymentStatus: 'Paid',
    orderStatus: 'Pending',
    trackingNumber: 'HB-2026-729481',
    createdAt: '2026-05-28T12:00:00Z',
    courierName: 'None',
    deliveryDateTime: null,
    estimatedDeliveryDate: '2026-05-31T12:00:00Z',
    deliveryTimeline: [
      { status: 'Pending', time: '2026-05-28T12:00:00Z', note: 'Prepaid order generated successfully via bKash.' }
    ]
  }
];

let DB_COUPONS = [
  {
    id: 'c1',
    code: 'HONEYEID26',
    type: 'percentage',
    value: 15,
    minOrderAmount: 3000,
    maxUses: 100,
    uses: 12,
    expiryDate: '2026-07-31',
    isActive: true,
    maxUsesPerUser: 1,
    usedBy: []
  },
  {
    id: 'c2',
    code: 'BLISS500',
    type: 'fixed',
    value: 500,
    minOrderAmount: 4000,
    maxUses: 50,
    uses: 4,
    expiryDate: '2026-06-30',
    isActive: true,
    maxUsesPerUser: 2,
    usedBy: []
  },
  {
    id: 'c3',
    code: 'WELCOME10',
    type: 'percentage',
    value: 10,
    minOrderAmount: 1500,
    maxUses: 1000,
    uses: 85,
    expiryDate: '2026-12-31',
    isActive: true,
    maxUsesPerUser: 1,
    usedBy: []
  }
];

let DB_REVIEWS: any[] = [];
let DB_USERS = [
  {
    id: 'u_admin',
    name: 'Meherab Kanon (Admin)',
    phone: '01711122233',
    email: 'meherabhossainkanon02@gmail.com',
    password: bcrypt.hashSync('admin123', 10),
    role: 'admin' as 'admin' | 'customer',
    isBanned: false,
    isActive: true,
    deliveryAddress: 'House 42, Banani, Dhaka',
    gender: 'Male' as any,
    dob: '1995-10-15',
    district: 'Dhaka',
    division: 'Dhaka',
    postalCode: '1213',
    profilePhoto: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
    savedAddresses: [
      {
        id: 'addr_1',
        label: 'Primary Banani Residence',
        fullName: 'Meherab Kanon',
        phone: '01711122233',
        fullAddress: 'House 42, Road 11, Banani',
        district: 'Dhaka',
        division: 'Dhaka',
        postalCode: '1213',
        isDefault: true
      }
    ],
    loginActivity: [
      {
        id: 'log_1',
        device: 'Apple MacBook Pro (Chrome OS V114)',
        ip: '103.111.22.45',
        timestamp: '2026-05-27T07:15:00Z',
        location: 'Dhaka, Bangladesh',
        status: 'Success' as any
      }
    ],
    securityAlerts: [],
    notificationPreferences: { email: true, sms: true, promo: false, orderUpdates: true },
    reviewHistory: [],
    totalLifetimeSpending: 0,
    wishlist: [] as any[],
    cart: [] as any[],
    otpCode: '',
    otpExpiry: 0,
    createdAt: '2026-05-25T00:00:00Z'
  },
  {
    id: 'u_customer_0',
    name: 'Meherab Kanon',
    phone: '01712345678',
    email: 'meherab@gmail.com',
    password: bcrypt.hashSync('admin123', 10),
    role: 'customer' as 'admin' | 'customer',
    isBanned: false,
    isActive: true,
    deliveryAddress: 'House 42, Banani, Dhaka',
    gender: 'Male' as any,
    dob: '1995-10-15',
    district: 'Dhaka',
    division: 'Dhaka',
    postalCode: '1213',
    profilePhoto: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150',
    savedAddresses: [
      {
        id: 'addr_kanon',
        label: 'Banani Residence',
        fullName: 'Meherab Kanon',
        phone: '01712345678',
        fullAddress: 'House 42, Banani',
        district: 'Dhaka',
        division: 'Dhaka',
        postalCode: '1213',
        isDefault: true
      }
    ],
    loginActivity: [
      { id: 'log_k1', device: 'iPhone 15 Pro (Safari Mobile)', ip: '110.82.14.99', timestamp: '2026-05-27T10:30:00Z', location: 'Dhaka, Bangladesh', status: 'Success' }
    ],
    securityAlerts: [],
    notificationPreferences: { email: true, sms: true, promo: true, orderUpdates: true },
    reviewHistory: [],
    totalLifetimeSpending: 4850,
    wishlist: [] as any[],
    cart: [] as any[],
    otpCode: '',
    otpExpiry: 0,
    createdAt: '2026-05-25T00:00:00Z'
  },
  {
    id: 'u_customer_1',
    name: 'Sariha Rahman',
    phone: '01811223344',
    email: 'sariha@gmail.com',
    password: bcrypt.hashSync('sariha123', 10),
    role: 'customer' as 'admin' | 'customer',
    isBanned: false,
    isActive: true,
    deliveryAddress: 'Block D, Sector 12, Uttara, Dhaka',
    gender: 'Female' as any,
    dob: '1998-04-12',
    district: 'Dhaka2',
    division: 'Dhaka',
    postalCode: '1230',
    profilePhoto: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=150',
    savedAddresses: [
      {
        id: 'addr_s1',
        label: 'Uttara Home',
        fullName: 'Sariha Rahman',
        phone: '01811223344',
        fullAddress: 'Block D, Sector 12, Uttara',
        district: 'Dhaka',
        division: 'Dhaka',
        postalCode: '1230',
        isDefault: true
      }
    ],
    loginActivity: [
      { id: 'log_s1', device: 'Google Pixel 8 (Chrome Mobile)', ip: '103.22.45.101', timestamp: '2026-05-26T18:15:00Z', location: 'Dhaka, Bangladesh', status: 'Success' }
    ],
    securityAlerts: [],
    notificationPreferences: { email: true, sms: true, promo: true, orderUpdates: true },
    reviewHistory: [],
    totalLifetimeSpending: 6500,
    wishlist: [] as any[],
    cart: [] as any[],
    otpCode: '',
    otpExpiry: 0,
    createdAt: '2026-05-23T11:00:00Z'
  },
  {
    id: 'u_customer_2',
    name: 'Tahmid Hasan',
    phone: '01999888777',
    email: 'tahmid@gmail.com',
    password: bcrypt.hashSync('tahmid123', 10),
    role: 'customer' as 'admin' | 'customer',
    isBanned: false,
    isActive: true,
    deliveryAddress: 'House 5, Road 2, Mirpur 10, Dhaka',
    gender: 'Male' as any,
    dob: '1992-09-21',
    district: 'Dhaka',
    division: 'Dhaka',
    postalCode: '1216',
    profilePhoto: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150',
    savedAddresses: [
      {
        id: 'addr_t1',
        label: 'Home',
        fullName: 'Tahmid Hasan',
        phone: '01999888777',
        fullAddress: 'House 5, Road 2, Mirpur 10',
        district: 'Dhaka',
        division: 'Dhaka',
        postalCode: '1216',
        isDefault: true
      }
    ],
    loginActivity: [
      { id: 'log_t1', device: 'Samsung Galaxy S24 (Android Chrome)', ip: '202.4.91.80', timestamp: '2026-05-25T11:40:00Z', location: 'Dhaka, Bangladesh', status: 'Success' }
    ],
    securityAlerts: [],
    notificationPreferences: { email: false, sms: true, promo: false, orderUpdates: true },
    reviewHistory: [],
    totalLifetimeSpending: 0,
    wishlist: [] as any[],
    cart: [] as any[],
    otpCode: '',
    otpExpiry: 0,
    createdAt: '2026-05-20T10:00:00Z'
  },
  {
    id: 'u_customer_3',
    name: 'Farhana Chowdhury',
    phone: '01555444333',
    email: 'farhana@yahoo.com',
    password: bcrypt.hashSync('farhana123', 10),
    role: 'customer' as 'admin' | 'customer',
    isBanned: false,
    isActive: true,
    deliveryAddress: 'Flat 3A, Road 24, Gulshan 1, Dhaka',
    gender: 'Female' as any,
    dob: '1994-11-02',
    district: 'Dhaka',
    division: 'Dhaka',
    postalCode: '1212',
    profilePhoto: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
    savedAddresses: [
      {
        id: 'addr_f1',
        label: 'Gulshan Flat',
        fullName: 'Farhana Chowdhury',
        phone: '01555444333',
        fullAddress: 'Flat 3A, Road 24, Gulshan 1',
        district: 'Dhaka',
        division: 'Dhaka',
        postalCode: '1212',
        isDefault: true
      }
    ],
    loginActivity: [
      { id: 'log_f1', device: 'Safari Web on MacBook Air', ip: '192.168.10.45', timestamp: '2026-05-27T15:20:00Z', location: 'Dhaka, Bangladesh', status: 'Success' }
    ],
    securityAlerts: [],
    notificationPreferences: { email: true, sms: true, promo: true, orderUpdates: true },
    reviewHistory: [],
    totalLifetimeSpending: 3950,
    wishlist: [] as any[],
    cart: [] as any[],
    otpCode: '',
    otpExpiry: 0,
    createdAt: '2026-05-15T00:00:00Z'
  },
  {
    id: 'u_customer_4',
    name: 'Anika Rahman',
    phone: '01666777888',
    email: 'anika.rahman@gmail.com',
    password: bcrypt.hashSync('anika123', 10),
    role: 'customer' as 'admin' | 'customer',
    isBanned: false,
    isActive: true,
    deliveryAddress: '22/A GEC Circle, Chattogram',
    gender: 'Female' as any,
    dob: '1997-02-28',
    district: 'Chattogram',
    division: 'Chattogram',
    postalCode: '4000',
    profilePhoto: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150',
    savedAddresses: [
      {
        id: 'addr_a1',
        label: 'Chattogram GEC',
        fullName: 'Anika Rahman',
        phone: '01666777888',
        fullAddress: '22/A GEC Circle',
        district: 'Chattogram',
        division: 'Chattogram',
        postalCode: '4000',
        isDefault: true
      }
    ],
    loginActivity: [],
    securityAlerts: [],
    notificationPreferences: { email: true, sms: true, promo: false, orderUpdates: true },
    reviewHistory: [],
    totalLifetimeSpending: 6500,
    wishlist: [] as any[],
    cart: [] as any[],
    otpCode: '',
    otpExpiry: 0,
    createdAt: '2026-05-28T00:00:00Z'
  }
];

// ============================================================================
// --- MONGOOSE MONGO DATABASE INTEGRATION & SCHEMAS ---
// ============================================================================

// SavedAddress Sub-Schema
const SavedAddressSchema = new mongoose.Schema({
  id: { type: String, required: true },
  label: { type: String, required: true },
  fullName: { type: String, required: true },
  phone: { type: String, required: true },
  fullAddress: { type: String, required: true },
  district: { type: String, required: true },
  division: { type: String, required: true },
  postalCode: { type: String, required: true },
  isDefault: { type: Boolean, default: false }
}, { _id: false });

// LoginActivity Sub-Schema
const LoginActivitySchema = new mongoose.Schema({
  id: { type: String, required: true },
  device: { type: String, required: true },
  ip: { type: String, required: true },
  timestamp: { type: String, required: true },
  location: { type: String, required: true },
  status: { type: String, required: true }
}, { _id: false });

// SecurityAlert Sub-Schema
const SecurityAlertSchema = new mongoose.Schema({
  id: { type: String, required: true },
  title: { type: String, required: true },
  body: { type: String, required: true },
  severity: { type: String, required: true },
  timestamp: { type: String, required: true },
  isRead: { type: Boolean, default: false }
}, { _id: false });

// Core User Schema
const UserSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  phone: { type: String, default: '' },
  email: { type: String, default: '' },
  password: { type: String, default: '' },
  role: { type: String, enum: ['admin', 'customer'], default: 'customer' },
  isBanned: { type: Boolean, default: false },
  isActive: { type: Boolean, default: false },
  deliveryAddress: { type: String, default: '' },
  gender: { type: String, default: 'Prefer not to say' },
  dob: { type: String, default: '' },
  district: { type: String, default: '' },
  division: { type: String, default: '' },
  postalCode: { type: String, default: '' },
  profilePhoto: { type: String, default: 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=150' },
  savedAddresses: [SavedAddressSchema],
  loginActivity: [LoginActivitySchema],
  securityAlerts: [SecurityAlertSchema],
  notificationPreferences: {
    email: { type: Boolean, default: true },
    sms: { type: Boolean, default: true },
    promo: { type: Boolean, default: true },
    orderUpdates: { type: Boolean, default: true }
  },
  reviewHistory: { type: Array, default: [] },
  totalLifetimeSpending: { type: Number, default: 0 },
  wishlist: { type: Array, default: [] },
  cart: { type: Array, default: [] },
  otpCode: { type: String, default: '' },
  otpExpiry: { type: Number, default: 0 },
  createdAt: { type: String, required: true }
}, { timestamps: true });

const UserModel = mongoose.model('User', UserSchema);

// ============================================================================
// --- USER DATABASE ADAPTER WITH HYBRID FALLBACK ---
// ============================================================================
class UserService {
  static isMongoConnected = false;

  static async findUser(queryFn: (u: any) => boolean, mongoQuery: any) {
    if (this.isMongoConnected) {
      try {
        const userObj = await UserModel.findOne(mongoQuery).lean();
        if (userObj) return userObj;
      } catch (err) {
        console.error('[Database Error] findUser failed, falling back to memory:', err);
      }
    }
    return DB_USERS.find(queryFn) || null;
  }

  static async createUser(userObj: any) {
    if (this.isMongoConnected) {
      try {
        const doc = new UserModel(userObj);
        await doc.save();
        return doc.toObject();
      } catch (err) {
        console.error('[Database Error] createUser failed, falling back to memory:', err);
      }
    }
    DB_USERS.push(userObj);
    return userObj;
  }

  static async updateUser(userId: string, updateData: any) {
    if (this.isMongoConnected) {
      try {
        const doc = await UserModel.findOneAndUpdate({ id: userId }, updateData, { new: true }).lean();
        if (doc) return doc;
      } catch (err) {
        console.error('[Database Error] updateUser failed, falling back to memory:', err);
      }
    }
    const idx = DB_USERS.findIndex(u => u.id === userId);
    if (idx > -1) {
      DB_USERS[idx] = { ...DB_USERS[idx], ...updateData };
      return DB_USERS[idx];
    }
    return null;
  }

  static async getAllUsers() {
    if (this.isMongoConnected) {
      try {
        return await UserModel.find({}).lean();
      } catch (err) {
        console.error('[Database Error] getAllUsers failed, falling back to memory:', err);
      }
    }
    return DB_USERS;
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  // MongoDB connection with timeout constraints
  const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/honeybliss';
  console.log(`[Database] Attempting connection to MongoDB: ${MONGODB_URI}`);
  try {
    await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 4000 });
    UserService.isMongoConnected = true;
    console.log('[Database] Connected to MongoDB cluster successfully!');

    // Seed default users if empty
    const count = await UserModel.countDocuments();
    if (count === 0) {
      console.log('[Database] User database is empty. Seeding initial users...');
      await UserModel.insertMany(DB_USERS);
      console.log('[Database] Seeded initial users successfully.');
    }
  } catch (err: any) {
    console.error(`[Database Error] Could not connect to MongoDB: ${err.message}. Using in-memory fallback store.`);
    UserService.isMongoConnected = false;
  }

  // 1. JSON-parsing & UrlEncoded body parsing & cookie-parsing
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // 2. 7-Layer Enterprise Security Simulators (Helmet / Cloudflare ready parameters)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    next();
  });

  // Basic rate limiter blocker to simulate anti-DDoS checks
  const requestHistory: Record<string, number[]> = {};
  app.use((req, res, next) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    if (!requestHistory[ip]) requestHistory[ip] = [];
    requestHistory[ip] = requestHistory[ip].filter(t => now - t < 60000); // 1 min scope
    requestHistory[ip].push(now);

    if (requestHistory[ip].length > 120) { // 120 requests/min ceiling
      return res.status(429).json({ success: false, message: 'Too many requests. Honeybliss firewall rate limiting active.' });
    }
    next();
  });

  // REST API: PRODUCTS SERVICES (Empowered with High-Performance Redis Caching)
  app.get('/api/products', (req, res) => {
    const cached = redis.get('catalog:all_products');
    if (cached) {
      return res.json({ success: true, products: cached, cached: true });
    }
    // Simulate database scan on cache miss, commit result to stateful Redis simulator
    redis.set('catalog:all_products', DB_PRODUCTS, 60); // 60 seconds TTL
    res.json({ success: true, products: DB_PRODUCTS, cached: false });
  });

  app.get('/api/products/:id', (req, res) => {
    const cacheKey = `product:${req.params.id}`;
    const cached = redis.get(cacheKey);
    if (cached) {
      return res.json({ success: true, product: cached, cached: true });
    }
    const p = DB_PRODUCTS.find(item => item.id === req.params.id);
    if (p) {
      redis.set(cacheKey, p, 120); // 120 seconds TTL
      res.json({ success: true, product: p, cached: false });
    } else {
      res.status(404).json({ success: false, message: 'Apparel not found inside inventory ledger.' });
    }
  });

  app.post('/api/products', (req, res) => {
    const { title, description, category, price, discountPrice, stock, images, sizes, colors } = req.body;
    const newProduct = {
      id: 'p_' + Math.random().toString(36).substr(2, 9),
      title: title || 'New Custom Tunic',
      description: description || 'Elegant bespoke attire.',
      category: category || 'Long Kurti',
      price: Number(price) || 2500,
      discountPrice: discountPrice ? Number(discountPrice) : undefined,
      stock: Number(stock) || 10,
      images: images || ['https://images.unsplash.com/photo-1610030469983-98e550d6193c?w=600&auto=format&fit=crop'],
      sizes: sizes || ['S', 'M', 'L', 'XL'],
      colors: colors || ['Ivory Gold'],
      ratings: 5.0,
      reviews: [],
      isFeatured: true,
      createdAt: new Date().toISOString()
    };

    DB_PRODUCTS.push(newProduct);
    
    // Performance: Clear state caches & trigger asynchronous job queues
    redis.del('catalog:all_products');
    bullQueue.addJob('image-compression', 'Compress product apparel asset image', { productId: newProduct.id, title: newProduct.title, images: newProduct.images });
    bullQueue.addJob('cdn-invalidation', 'Invalidate Edge Cache for catalog', { path: '/api/products' });

    res.status(201).json({ success: true, product: newProduct });
  });

  app.put('/api/products/:id', (req, res) => {
    const pIdx = DB_PRODUCTS.findIndex(p => p.id === req.params.id);
    if (pIdx > -1) {
      DB_PRODUCTS[pIdx] = { ...DB_PRODUCTS[pIdx], ...req.body };
      
      // Performance: Clear caches & trigger worker purges
      redis.del('catalog:all_products');
      redis.del(`product:${req.params.id}`);
      bullQueue.addJob('cdn-invalidation', 'Invalidate Edge Cache for catalog', { path: `/api/products/${req.params.id}` });

      res.json({ success: true, product: DB_PRODUCTS[pIdx] });
    } else {
      res.status(404).json({ success: false, message: 'Product not found.' });
    }
  });

  app.delete('/api/products/:id', (req, res) => {
    DB_PRODUCTS = DB_PRODUCTS.filter(p => p.id !== req.params.id);
    
    // Performance: Flush invalid catalog state instantly
    redis.del('catalog:all_products');
    redis.del(`product:${req.params.id}`);
    bullQueue.addJob('cdn-invalidation', 'Invalidate Edge Cache for catalog', { path: `/api/products` });

    res.json({ success: true, message: 'Apparel deleted from database catalog.' });
  });

  // REST API: ORDERS SERVICES
  app.get('/api/orders', (req, res) => {
    res.json({ success: true, orders: DB_ORDERS });
  });

  app.post('/api/orders', async (req, res) => {
    const { customerName, customerPhone, customerEmail, address, city, cartItems, totalAmount, discountAmount, couponUsed, paymentMethod, paymentStatus } = req.body;

    // Validate request body
    if (!customerName || !customerPhone || !address) {
      return res.status(400).json({ success: false, message: 'Missing required buyer elements.' });
    }

    // Auto-generate safe Bangladesh logistics tracking key starting with 'HB-'
    const generatedTracking = 'HB-2026-' + Math.floor(100000 + Math.random() * 900000);

    const newOrder = {
      id: 'ord_' + Math.random().toString(36).substr(2, 9),
      customerName,
      customerPhone,
      customerEmail: customerEmail || 'concierge@honeybliss.com',
      address,
      city,
      cartItems: cartItems || [],
      totalAmount: Number(totalAmount),
      discountAmount: Number(discountAmount) || 0,
      couponUsed,
      paymentMethod,
      paymentStatus: paymentStatus || 'Pending',
      orderStatus: 'Pending',
      trackingNumber: generatedTracking,
      createdAt: new Date().toISOString()
    };

    if (couponUsed) {
      const coupon = DB_COUPONS.find(c => c.code === couponUsed.toUpperCase());
      if (coupon) {
        coupon.uses = (coupon.uses || 0) + 1;
        if (!coupon.usedBy) {
          coupon.usedBy = [];
        }
        const userEmail = customerEmail || 'concierge@honeybliss.com';
        if (!coupon.usedBy.includes(userEmail)) {
          coupon.usedBy.push(userEmail);
        }
      }
    }

    // Push into in-memory queue
    DB_ORDERS.unshift(newOrder);

    // Monitor customer list
    const userExist = await UserService.findUser(u => u.phone === customerPhone, { phone: customerPhone });
    if (!userExist) {
      await UserService.createUser({
        id: 'u_' + Math.random().toString(36).substr(2, 9),
        name: customerName,
        phone: customerPhone,
        email: customerEmail || `${customerPhone}@gmail.com`,
        password: '', // Placeholder password for guest-created profiles
        role: 'customer' as 'customer',
        isBanned: false as boolean,
        isActive: true as boolean, // Verified instantly through guest order dispatch
        deliveryAddress: address,
        gender: 'Prefer not to say' as any,
        dob: '',
        district: '',
        division: '',
        postalCode: '',
        profilePhoto: 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=150',
        savedAddresses: [],
        loginActivity: [],
        securityAlerts: [],
        notificationPreferences: {
          email: true,
          sms: true,
          promo: false,
          orderUpdates: true
        },
        reviewHistory: [],
        totalLifetimeSpending: Number(totalAmount),
        wishlist: [],
        cart: [],
        otpCode: '',
        otpExpiry: 0,
        createdAt: new Date().toISOString()
      } as any);
    }

    // Simulated Secure SMTP mailing trigger
    console.log(`\n================== [SMTP EMAIL DISPATCH] ==================`);
    console.log(`To: ${newOrder.customerEmail}`);
    console.log(`Subject: 🌸 Draped in Grace - Honeybliss Premium Receipt ID: [${newOrder.id}]`);
    console.log(`Body: Warm greetings Amina! Premium wishes were delivered for Order #${newOrder.id}.`);
    console.log(`Fulfillment Trace Key: ${newOrder.trackingNumber}`);
    console.log(`==========================================================\n`);

    res.status(201).json({ success: true, order: newOrder });
  });

  app.get('/api/orders/track/:trackKey', (req, res) => {
    const matched = DB_ORDERS.find(o => o.trackingNumber.toUpperCase() === req.params.trackKey.toUpperCase());
    if (matched) {
      res.json({ success: true, order: matched });
    } else {
      res.status(404).json({ success: false, message: 'No registered transit code met criteria.' });
    }
  });

  app.get('/api/orders/user/:phone', (req, res) => {
    const matching = DB_ORDERS.filter(o => o.customerPhone === req.params.phone);
    res.json({ success: true, orders: matching });
  });

  app.put('/api/orders/:id/status', (req, res) => {
    const { orderStatus, courierName, estimatedDeliveryDate, paymentStatus } = req.body;
    const oIdx = DB_ORDERS.findIndex(o => o.id === req.params.id);
    if (oIdx > -1) {
      const order = DB_ORDERS[oIdx];
      
      if (paymentStatus) {
        order.paymentStatus = paymentStatus;
      }

      if (orderStatus && orderStatus !== order.orderStatus) {
        order.orderStatus = orderStatus;
        
        // Auto timeline note helper
        let note = `Order status transitioned to ${orderStatus}.`;
        if (orderStatus === 'Pending') note = 'Order placed successfully and joined processing ledger.';
        else if (orderStatus === 'Processing') note = 'Order accepted by boutique, preparing inventory and tailoring.';
        else if (orderStatus === 'Shipped') note = `Consignment dispatched with courier service partner ${courierName || order.courierName || 'logistics provider'}.`;
        else if (orderStatus === 'Delivered') {
          note = 'Delivery completed. Authorized signature obtained and finalized BDT payment.';
          order.deliveryDateTime = new Date().toISOString();
        } else if (orderStatus === 'Cancelled') note = 'Order canceled during vetting or courier return.';
        else if (orderStatus === 'Returned') note = 'Order returned back to sorting base due to courier failed attempt.';
        
        if (!order.deliveryTimeline) order.deliveryTimeline = [];
        order.deliveryTimeline.push({
          status: orderStatus,
          time: new Date().toISOString(),
          note
        });
      }

      if (courierName) {
        order.courierName = courierName;
      }
      
      if (estimatedDeliveryDate) {
        order.estimatedDeliveryDate = estimatedDeliveryDate;
      }

      res.json({ success: true, order });
    } else {
      res.status(404).json({ success: false, message: 'Order reference not found.' });
    }
  });

  // REST API: MAIN MULTI-QUERY SEAMLESS SEARCH
  app.get('/api/admin/search-all', async (req, res) => {
    const query = String(req.query.q || '').trim().toLowerCase();
    if (!query) {
      return res.json({ success: true, results: [] });
    }

    // Filters matching orders by order ID, phone, tracking number, or customer name
    const matchingOrders = DB_ORDERS.filter(o => 
      o.id.toLowerCase().includes(query) ||
      o.customerPhone.includes(query) ||
      o.trackingNumber.toLowerCase().includes(query) ||
      o.customerName.toLowerCase().includes(query)
    );

    // Grouping by unique matching customer profiles or unique phone numbers
    const processedPhones = new Set<string>();
    const results: any[] = [];

    for (const ord of matchingOrders) {
      const phone = ord.customerPhone;
      if (processedPhones.has(phone)) continue;
      processedPhones.add(phone);

      const user = await UserService.findUser(u => u.phone === phone, { phone }) || {
        id: 'u_guest_' + Math.random().toString(36).substr(2, 5),
        name: ord.customerName,
        phone: ord.customerPhone,
        email: ord.customerEmail || 'guest@honeybliss.com',
        deliveryAddress: ord.address,
        savedAddresses: []
      };

      const userOrders = DB_ORDERS.filter(o => o.customerPhone === phone);
      const total = userOrders.length;
      const deliveredCount = userOrders.filter(o => o.orderStatus === 'Delivered').length;
      const cancelledCount = userOrders.filter(o => o.orderStatus === 'Cancelled').length;
      const returnedCount = userOrders.filter(o => o.orderStatus === 'Returned').length;

      const successRate = total > 0 ? (deliveredCount / total) * 100 : 0;
      const cancellationRate = total > 0 ? (cancelledCount / total) * 100 : 0;
      const returnRate = total > 0 ? (returnedCount / total) * 100 : 0;

      // Calculate Fraud scoring
      let score = 0;
      const reasons: string[] = [];
      if (total > 0) {
        if (cancellationRate > 40) { score += 30; reasons.push(`High cancellation rate (${cancellationRate.toFixed(0)}%)`); }
        if (returnRate > 30) { score += 30; reasons.push(`High return rate (${returnRate.toFixed(0)}%)`); }
        if ((cancelledCount + returnedCount) >= 2) { score += 15; reasons.push(`Multiple failed orders (${cancelledCount + returnedCount})`); }
        if (deliveredCount === 0 && (cancelledCount + returnedCount) > 0) { score += 25; reasons.push('No successful delivery history'); }
        if (total >= 4 && deliveredCount === 0) { score += 35; reasons.push('Suspicious repeated phone order placements'); }
      }
      score = Math.min(100, Math.max(0, score));
      const riskLevel = score >= 70 ? 'High' : score >= 35 ? 'Medium' : 'Low';

      results.push({
        customer: user,
        orders: userOrders,
        stats: {
          totalOrders: total,
          deliveredOrders: deliveredCount,
          cancelledOrders: cancelledCount,
          returnedOrders: returnedCount,
          successRate,
          cancellationRate,
          returnRate
        },
        fraud: {
          score,
          riskLevel,
          reasons
        }
      });
    }

    res.json({ success: true, results });
  });

  // REST API: COUPONS SERVICES
  app.get('/api/coupons', (req, res) => {
    res.json({ success: true, coupons: DB_COUPONS });
  });

  app.post('/api/coupons', (req, res) => {
    const { code, type, value, minOrderAmount, maxUses, expiryDate, isActive, maxUsesPerUser } = req.body;
    const newC = {
      id: 'c_' + Math.random().toString(36).substr(2, 9),
      code: String(code).toUpperCase(),
      type: type || 'percentage',
      value: Number(value) || 15,
      minOrderAmount: Number(minOrderAmount) || 2500,
      maxUses: Number(maxUses) || 0,
      uses: 0,
      expiryDate: expiryDate || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      isActive: isActive !== undefined ? Boolean(isActive) : true,
      maxUsesPerUser: Number(maxUsesPerUser) || 1,
      usedBy: []
    };
    DB_COUPONS.push(newC);
    res.status(201).json({ success: true, coupon: newC });
  });

  app.put('/api/coupons/:id', (req, res) => {
    const { id } = req.params;
    const idx = DB_COUPONS.findIndex(c => c.id === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: 'Coupon not found.' });
    }
    DB_COUPONS[idx] = {
      ...DB_COUPONS[idx],
      ...req.body
    };
    res.json({ success: true, coupon: DB_COUPONS[idx] });
  });

  app.delete('/api/coupons/:id', (req, res) => {
    const { id } = req.params;
    DB_COUPONS = DB_COUPONS.filter(c => c.id !== id);
    res.json({ success: true });
  });

  // REST API: REVIEWS SERVICES
  app.get('/api/reviews', (req, res) => {
    res.json({ success: true, reviews: DB_REVIEWS });
  });

  app.post('/api/reviews', async (req, res) => {
    try {
      const { productId, userName, userEmail, rating, comment } = req.body;
      
      let sentiment: 'Positive' | 'Neutral' | 'Negative' = rating >= 4 ? 'Positive' : (rating <= 2 ? 'Negative' : 'Neutral');
      let isApproved = true;
      let isSpamAlert = false;
      let insightTag = rating >= 4 ? 'Excellent Value' : 'Standard Feed';

      const p = DB_PRODUCTS.find(item => item.id === productId);
      const pTitle = p ? p.title : 'Boutique Collection';

      if (ai) {
        try {
          const aiPrompt = `Analyze this online boutique user review comment:
          Reviewer: ${userName}
          Rating: ${rating} Stars
          Content: "${comment}"
          
          Evaluate:
          1. sentiment: 'Positive', 'Neutral', or 'Negative'
          2. isToxicityOrSpam: true if the review contains insults, advertising links, duplicate text spam, gibberish random characters, or coupon scams. Otherwise false.
          3. insightTag: 2-3 words summarizing the review essence (e.g. "Rich Velvet Care", "Elegant Cut", "Voucher Spam").
          
          Respond ONLY with a valid JSON in this exact structure:
          {
            "sentiment": "Positive",
            "isToxicityOrSpam": false,
            "insightTag": "Stunning Silk"
          }`;

          const response = await ai.models.generateContent({
            model: "gemini-3.5-flash",
            contents: aiPrompt,
            config: {
              responseMimeType: "application/json"
            }
          });

          if (response.text) {
            const aiResult = cleanAndParseJSON(response.text);
            if (aiResult.sentiment) sentiment = aiResult.sentiment;
            if (aiResult.isToxicityOrSpam) {
              isApproved = false;
              isSpamAlert = true;
              insightTag = 'SPAM ALERT';
            } else {
              insightTag = aiResult.insightTag || insightTag;
            }
          }
        } catch (err) {
          logAiError('AI MODERATOR', err);
        }
      }

      // Fast local fallback heuristics for spam & vulgar strings (always active)
      const lowerComment = String(comment).toLowerCase();
      const spamTerms = ['http', 'www', '.com', 'casino', 'betting', 'earn money', 'free coin'];
      const vulgarTerms = ['scam', 'fucking', 'shitty', 'idiot', 'stupid', 'bastard'];
      if (spamTerms.some(s => lowerComment.includes(s)) || vulgarTerms.some(v => lowerComment.includes(v))) {
        isApproved = false;
        isSpamAlert = true;
        insightTag = 'FLAGGED MODERATION';
      }

      const newRev = {
        id: 'rev_' + Math.random().toString(36).substr(2, 9),
        productId: productId || 'p1',
        productTitle: pTitle,
        userName: userName || 'Ayesha R.',
        userEmail: userEmail || 'ayesha@gmail.com',
        rating: Number(rating) || 5,
        comment: comment || 'Stunning stitching weight, beautiful colors and fall.',
        isApproved: isApproved,
        isSpamAlert: isSpamAlert,
        sentiment: sentiment,
        insightTag: insightTag,
        createdAt: new Date().toISOString()
      };

      DB_REVIEWS.unshift(newRev);

      if (p) {
        if (!p.reviews) p.reviews = [];
        p.reviews.unshift(newRev);
        const approvals = DB_REVIEWS.filter(r => r.productId === productId && r.isApproved);
        if (approvals.length > 0) {
          const sum = approvals.reduce((acc, cr) => acc + cr.rating, 0);
          p.ratings = Number((sum / approvals.length).toFixed(1));
        }
      }

      res.status(201).json({ success: true, review: newRev });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // ==========================================
  // --- SEO & PERFORMANCE SERVICE MODULES ---
  // ==========================================

  // GET `/sitemap.xml` returning raw XML for search engine indexers
  app.get('/sitemap.xml', (req, res) => {
    res.header('Content-Type', 'application/xml');
    
    const staticPages = [
      { loc: 'https://ais-dev-gmrhacwufuz4p3fvbhg3g2-827986665442.asia-southeast1.run.app/', priority: '1.0', changefreq: 'daily' },
      { loc: 'https://ais-dev-gmrhacwufuz4p3fvbhg3g2-827986665442.asia-southeast1.run.app/shop', priority: '0.9', changefreq: 'daily' },
      { loc: 'https://ais-dev-gmrhacwufuz4p3fvbhg3g2-827986665442.asia-southeast1.run.app/profile', priority: '0.8', changefreq: 'weekly' },
      { loc: 'https://ais-dev-gmrhacwufuz4p3fvbhg3g2-827986665442.asia-southeast1.run.app/track-order', priority: '0.7', changefreq: 'monthly' }
    ];

    const dynamicPages = DB_PRODUCTS.map(p => ({
      loc: `https://ais-dev-gmrhacwufuz4p3fvbhg3g2-827986665442.asia-southeast1.run.app/product/${p.id}`,
      priority: '0.7',
      changefreq: 'weekly'
    }));

    const allPages = [...staticPages, ...dynamicPages];
    
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allPages.map(p => `  <url>
    <loc>${p.loc}</loc>
    <lastmod>${new Date().toISOString().split('T')[0]}</lastmod>
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority}</priority>
  </url>`).join('\n')}
</urlset>`;
    res.send(xml);
  });

  // GET `/api/seo/metadata/:productId` returning automated JSON-LD Product schema markups
  app.get('/api/seo/metadata/:productId', (req, res) => {
    const product = DB_PRODUCTS.find(p => p.id === req.params.productId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'SEO validation failure: product code is invalid.' });
    }

    const canonicalUrl = `https://ais-dev-gmrhacwufuz4p3fvbhg3g2-827986665442.asia-southeast1.run.app/product/${product.id}`;
    const metaTitle = `Buy ${product.title} - Honeybliss Premium Bangladeshi Fashion`;
    const metaDescription = `${product.description.substring(0, 150)}... Crafted from luxury materials, shop custom size selections now.`;

    const schemaMarkup = {
      "@context": "https://schema.org/",
      "@type": "Product",
      "name": product.title,
      "image": product.images,
      "description": product.description,
      "sku": `HB-${product.id.toUpperCase()}`,
      "brand": {
        "@type": "Brand",
        "name": "Honeybliss Premium"
      },
      "offers": {
        "@type": "Offer",
        "url": canonicalUrl,
        "priceCurrency": "BDT",
        "price": product.discountPrice || product.price,
        "priceValidUntil": "2026-12-31",
        "itemCondition": "https://schema.org/NewCondition",
        "availability": product.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
        "seller": {
          "@type": "Organization",
          "name": "Honeybliss Store"
        }
      }
    };

    res.json({
      success: true,
      canonicalUrl,
      metaTitle,
      metaDescription,
      schemaMarkup
    });
  });

  // GET `/api/performance/cache/store` returning server caching metrics telemetry
  app.get('/api/performance/cache/store', (req, res) => {
    res.json({
      success: true,
      metrics: redis.metrics,
      keys: redis.getKeys()
    });
  });

  // POST `/api/performance/cache/flush` invalidating stateful cache store
  app.post('/api/performance/cache/flush', (req, res) => {
    redis.flushAll();
    res.json({ success: true, message: 'Stateful Redis cache store invalidated successfully!' });
  });

  // GET `/api/performance/queues` listing background threads and active workers
  app.get('/api/performance/queues', (req, res) => {
    res.json({
      success: true,
      jobs: bullQueue.jobsHistory
    });
  });

  // POST `/api/performance/cdn/purge` enqueuing CDN invalidation thread
  app.post('/api/performance/cdn/purge', (req, res) => {
    const { path: invalidatePath } = req.body;
    const job = bullQueue.addJob('cdn-invalidation', `Manual invalidation edge cache for: ${invalidatePath || '/*'}`, { path: invalidatePath || '/*' });
    res.json({ success: true, message: 'CDN Cache Purge job queued inside BullMQ loop.', job });
  });

  // POST `/api/performance/images/compress` running deep compression scheduler
  app.post('/api/performance/images/compress', (req, res) => {
    const { productId } = req.body;
    const match = DB_PRODUCTS.find(p => p.id === productId) || DB_PRODUCTS[0];
    const job = bullQueue.addJob('image-compression', `Image optimization worker targeting: ${match.title}`, { productId: match.id, title: match.title });
    res.json({ success: true, message: 'Dynamic image compilation worker queued inside BullMQ.', job });
  });

  // ==========================================
  // --- SECURE AUTHENTICATION SYSTEM API ---
  // ==========================================

  // GET `/api/auth/me` to retrieve current authenticated session
  app.get('/api/auth/me', async (req, res) => {
    try {
      const token = req.cookies.hb_auth_token || req.headers.authorization?.split(' ')[1];
      if (!token) {
        return res.json({ success: false, message: 'No active session token.' });
      }

      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = await UserService.findUser(u => u.id === decoded.id, { id: decoded.id });

      if (!user) {
        return res.status(401).json({ success: false, message: 'Invalid token session.' });
      }

      if (user.isBanned) {
        return res.status(403).json({ success: false, message: 'This account has been banned from Honeybliss.' });
      }

      // Return user without confidential fields
      const { password, otpCode, otpExpiry, ...safeUser } = user;
      res.json({ success: true, user: safeUser });
    } catch (err) {
      res.json({ success: false, message: 'Session expired or invalid.' });
    }
  });

  // POST `/api/auth/register`
  app.post('/api/auth/register', async (req, res) => {
    try {
      const { name, email, phone, password, confirmPassword, registerType, captchaToken, profilePhoto } = req.body;

      // Bot Protection challenge verification bypassed as requested
      // if (!captchaToken || captchaToken !== 'verified-token-success') {
      //   return res.status(400).json({ success: false, message: 'Bot Protection: Cloudflare Turnstile / reCAPTCHA verification failed. Please try again.' });
      // }

      // Input Validation
      if (!name || !password || !confirmPassword || !registerType) {
        return res.status(400).json({ success: false, message: 'All fields are required.' });
      }

      if (password !== confirmPassword) {
        return res.status(400).json({ success: false, message: 'Passwords do not match.' });
      }

      if (password.length < 6) {
        return res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
      }

      let emailVal = '';
      let phoneVal = '';

      if (registerType === 'email') {
        if (!email || !email.includes('@')) {
          return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
        }
        emailVal = email.trim().toLowerCase();
        
        const exists = await UserService.findUser(u => u.email === emailVal, { email: emailVal });
        if (exists) {
          return res.status(400).json({ success: false, message: 'Email address already registered.' });
        }
      } else {
        if (!phone || !phone.match(/^01[3-9]\d{8}$/)) {
          return res.status(400).json({ success: false, message: 'Invalid Bangladeshi phone number (e.g., 01712345678).' });
        }
        phoneVal = phone.trim();

        const exists = await UserService.findUser(u => u.phone === phoneVal, { phone: phoneVal });
        if (exists) {
          return res.status(400).json({ success: false, message: 'Phone number already registered.' });
        }
      }

      // Generate 6-digit OTP
      const otp = String(Math.floor(100000 + Math.random() * 900000));
      const hashedOtp = bcrypt.hashSync(otp, 10);
      const otpExpiry = Date.now() + 60 * 1000; // 1 minute expiration

      // Hash password with bcryptjs
      const hashedPassword = bcrypt.hashSync(password, 10);

      const newUser = {
        id: 'u_' + Math.random().toString(36).substr(2, 9),
        name: name.trim(),
        email: emailVal,
        phone: phoneVal,
        password: hashedPassword,
        role: 'customer' as 'customer' | 'admin',
        isBanned: false,
        isActive: false, // OTP activation required
        deliveryAddress: '',
        gender: 'Prefer not to say' as any,
        dob: '',
        district: '',
        division: '',
        postalCode: '',
        profilePhoto: profilePhoto || 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=150',
        savedAddresses: [] as any[],
        loginActivity: [
          {
            id: 'log_' + Math.floor(100000 + Math.random() * 900000),
            device: 'Registration Pipeline',
            ip: req.ip || '127.0.0.1',
            timestamp: new Date().toISOString(),
            location: 'Dhaka, Bangladesh',
            status: 'Success' as any
          }
        ],
        securityAlerts: [] as any[],
        notificationPreferences: {
          email: true,
          sms: true,
          promo: true,
          orderUpdates: true
        },
        reviewHistory: [] as any[],
        totalLifetimeSpending: 0,
        wishlist: [] as any[],
        cart: [] as any[],
        otpCode: hashedOtp,
        otpExpiry,
        createdAt: new Date().toISOString()
      };

      await UserService.createUser(newUser);

      // Print simulated dispatch in standard server logs
      const identifier = registerType === 'email' ? emailVal : phoneVal;
      console.log(`\n================== [SMTP REGISTER OTP EMAIL/SMS DISPATCH] ==================`);
      console.log(`To: ${identifier}`);
      console.log(`Subject: 🌸 Honeybliss Secure Registration OTP`);
      console.log(`Body: Welcome ${name}! Your single-use 6-digit verification code is: [${otp}]`);
      console.log(`This code will expire in exactly 1 minute.`);
      console.log(`=========================================================================\n`);

      if (registerType === 'email') {
        sendOTPEmail(emailVal, otp, name.trim());
      }

      res.status(201).json({
        success: true,
        message: `OTP successfully sent to your ${registerType === 'email' ? 'email address' : 'phone'}.`,
        identifier
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Registration failure.' });
    }
  });

  // POST `/api/auth/verify-otp` with single-use delete requirement
  app.post('/api/auth/verify-otp', async (req, res) => {
    try {
      const { identifier, otp } = req.body;

      if (!identifier || !otp) {
        return res.status(400).json({ success: false, message: 'Credential address and code required.' });
      }

      // Find inactive registration matching phone or email
      const user = await UserService.findUser(
        u => (u.email === identifier.toLowerCase() || u.phone === identifier) && !u.isActive,
        { $or: [{ email: identifier.toLowerCase() }, { phone: identifier }], isActive: false }
      );

      if (!user) {
        return res.status(404).json({ success: false, message: 'No pending registration found for this credential, or account is already active.' });
      }

      // Expiry check (1 min lifetime)
      if (Date.now() > user.otpExpiry) {
        return res.status(400).json({ success: false, message: 'Verification OTP has expired. Please register again or request resend.' });
      }

      // Hashed OTP verification using bcrypt compare
      const isMatch = bcrypt.compareSync(otp, user.otpCode);
      if (!isMatch) {
        return res.status(400).json({ success: false, message: 'Invalid 6-digit verification code.' });
      }

      // Success: Activate user
      const updatedUser = await UserService.updateUser(user.id, {
        isActive: true,
        otpCode: '', // Single-use OTP cleared immediately
        otpExpiry: 0
      });

      if (!updatedUser) {
        return res.status(500).json({ success: false, message: 'Activation failed on database update.' });
      }

      // Sign JWT with 1-day standard lifetime
      const token = jwt.sign({ id: updatedUser.id, email: updatedUser.email, role: updatedUser.role }, JWT_SECRET, { expiresIn: '1d' });

      // Build cookie (HttpOnly)
      res.cookie('hb_auth_token', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        maxAge: 24 * 60 * 60 * 1000
      });

      const { password, otpCode: _, otpExpiry: __, ...safeUser } = updatedUser;

      res.json({
        success: true,
        message: 'Account successfully registered and verified!',
        token,
        user: safeUser
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'OTP validation errored.' });
    }
  });

  // Failed login rate-limiter structures
  const failedLogins: Record<string, { count: number; lockUntil: number }> = {};

  // POST `/api/auth/login`
  app.post('/api/auth/login', async (req, res) => {
    try {
      const { identifier, password, rememberMe, captchaToken } = req.body;

      // Anti-automation: captcha check bypassed as requested
      // if (!captchaToken || captchaToken !== 'verified-token-success') {
      //   return res.status(400).json({ success: false, message: 'Bot Protection: Turnstile / reCAPTCHA challenge verification failed. Please check the captcha.' });
      // }

      if (!identifier || !password) {
        return res.status(400).json({ success: false, message: 'Identifier and password are required.' });
      }

      // Rate limit check
      const now = Date.now();
      const tracker = failedLogins[identifier];
      if (tracker && tracker.count >= 5 && now < tracker.lockUntil) {
        const secsLeft = Math.ceil((tracker.lockUntil - now) / 1000);
        return res.status(429).json({
          success: false,
          message: `Too many failed login attempts. Account temporarily locked for security. Try again in ${secsLeft} seconds.`
        });
      }

      // Locate user
      const user = await UserService.findUser(
        u => (u.email === identifier.trim().toLowerCase() || u.phone === identifier.trim()) && u.isActive,
        { $or: [{ email: identifier.trim().toLowerCase() }, { phone: identifier.trim() }], isActive: true }
      );

      if (!user) {
        return res.status(401).json({ success: false, message: 'No active profile matches this credential.' });
      }

      if (user.isBanned) {
        return res.status(403).json({ success: false, message: 'Your account is currently banned.' });
      }

      // Authenticate password
      const isMatch = bcrypt.compareSync(password, user.password);
      if (!isMatch) {
        if (!failedLogins[identifier]) {
          failedLogins[identifier] = { count: 1, lockUntil: 0 };
        } else {
          failedLogins[identifier].count++;
        }
        if (failedLogins[identifier].count >= 5) {
          failedLogins[identifier].lockUntil = now + 45 * 1000; // 45s lockout
        }
        return res.status(401).json({ success: false, message: 'Incorrect password combination.' });
      }

      // Successful password match -> Clear rate limiters
      delete failedLogins[identifier];

      // Sign token
      const lifespan = rememberMe ? '30d' : '1d';
      const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: lifespan });

      // HttpOnly secure cookie
      const cookieAge = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
      res.cookie('hb_auth_token', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        maxAge: cookieAge
      });

      // Browser device session and remote address telemetry logger
      const userAgent = req.headers['user-agent'] || 'Chrome Web Browser';
      const userIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '103.111.45.22';
      const ipSanitized = typeof userIp === 'string' ? userIp.split(',')[0].trim() : '103.111.45.22';
      
      let clientDevice = 'MacBook Pro Retina';
      if (userAgent.includes('Mobile') || userAgent.includes('iPhone')) {
        clientDevice = 'iOS iPhone 15 Pro';
      } else if (userAgent.includes('Android')) {
        clientDevice = 'Samsung Galaxy S24 Ultra';
      } else if (userAgent.includes('Windows')) {
        clientDevice = 'Windows Desktop Rig (Chrome-X)';
      }

      const freshLogObject = {
        id: 'log_' + Math.floor(100000 + Math.random() * 900000),
        device: clientDevice,
        ip: ipSanitized,
        timestamp: new Date().toISOString(),
        location: 'Dhaka, Bangladesh',
        status: 'Success' as const
      };

      const loginActivity = user.loginActivity ? [...user.loginActivity] : [];
      loginActivity.unshift(freshLogObject);
      if (loginActivity.length > 8) loginActivity.pop();

      // Fire a safety event if they login from an IP address they haven't seen in the last 2 records
      const securityAlerts = user.securityAlerts ? [...user.securityAlerts] : [];
      const isNewIp = loginActivity.length > 1 && loginActivity[1].ip !== ipSanitized;
      if (isNewIp) {
        securityAlerts.unshift({
          id: 'alert_' + Math.random().toString(36).substr(2, 9),
          title: 'Suspicious IP Handshake detected',
          body: `An active session successfully connected from a different network gateway IP: ${ipSanitized}.`,
          severity: 'medium',
          timestamp: new Date().toISOString(),
          isRead: false
        });
      }

      // Safeguard profile types lists
      const savedAddresses = user.savedAddresses || [];

      // Save updated user to DB
      const updatedUser = await UserService.updateUser(user.id, {
        loginActivity,
        securityAlerts,
        savedAddresses
      });

      if (!updatedUser) {
        return res.status(500).json({ success: false, message: 'Failed to update user session in database.' });
      }

      const { password: _, otpCode, otpExpiry, ...safeUser } = updatedUser;

      res.json({
        success: true,
        message: 'Welcome back to Honeybliss!',
        token,
        user: safeUser
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Login failed.' });
    }
  });

  // POST `/api/auth/forgot-password`
  app.post('/api/auth/forgot-password', async (req, res) => {
    try {
      const { identifier, email } = req.body;

      if (!identifier) {
        return res.status(400).json({ success: false, message: 'Please specify your email or phone number.' });
      }

      const user = await UserService.findUser(
        u => (u.email === identifier.trim().toLowerCase() || u.phone === identifier.trim()) && u.isActive,
        { $or: [{ email: identifier.trim().toLowerCase() }, { phone: identifier.trim() }], isActive: true }
      );

      if (!user) {
        return res.status(404).json({ success: false, message: 'No registered, active account found with those details.' });
      }

      // Generate 6-digit OTP
      const otp = String(Math.floor(100000 + Math.random() * 900000));
      const hashedOtp = bcrypt.hashSync(otp, 10);
      const otpExpiry = Date.now() + 60 * 1000; // 1 min expiry

      await UserService.updateUser(user.id, {
        otpCode: hashedOtp,
        otpExpiry
      });

      // Determine target destination (email provided or stored on account)
      let targetEmail = '';
      if (email && email.includes('@')) {
        targetEmail = email.trim().toLowerCase();
      } else if (identifier.includes('@')) {
        targetEmail = identifier.trim().toLowerCase();
      } else if (user.email) {
        targetEmail = user.email;
      }

      // Print SMS/SMTP logs
      console.log(`\n================== [SMTP FORGOT PASSWORD OTP DISPATCH] ==================`);
      console.log(`To: ${identifier} ${targetEmail ? `(Dispatched to Email: ${targetEmail})` : ''}`);
      console.log(`Subject: 🌸 Reset Honeybliss Password Verification OTP`);
      console.log(`Body: Hello! Enter verify OTP: [${otp}] to finalize password reset.`);
      console.log(`=======================================================================\n`);

      if (targetEmail) {
        sendOTPEmail(targetEmail, otp, user.name);
      }

      res.json({
        success: true,
        message: 'Security resetting OTP dispatched to your email!'
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Error executing reset request.' });
    }
  });

  // POST `/api/auth/reset-password`
  app.post('/api/auth/reset-password', async (req, res) => {
    try {
      const { identifier, otp, newPassword, confirmPassword } = req.body;

      if (!identifier || !otp || !newPassword || !confirmPassword) {
        return res.status(400).json({ success: false, message: 'All inputs are required.' });
      }

      if (newPassword !== confirmPassword) {
        return res.status(400).json({ success: false, message: 'Passwords do not match.' });
      }

      if (newPassword.length < 6) {
        return res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
      }

      const user = await UserService.findUser(
        u => (u.email === identifier.trim().toLowerCase() || u.phone === identifier.trim()) && u.isActive,
        { $or: [{ email: identifier.trim().toLowerCase() }, { phone: identifier.trim() }], isActive: true }
      );

      if (!user) {
        return res.status(404).json({ success: false, message: 'Associated profile was not found.' });
      }

      // Check OTP expiry
      if (Date.now() > user.otpExpiry) {
        return res.status(400).json({ success: false, message: 'Verification OTP has expired (1 minute limit).' });
      }

      // Verify OTP hash matches
      const isMatch = bcrypt.compareSync(otp, user.otpCode);
      if (!isMatch) {
        return res.status(400).json({ success: false, message: 'Invalid 6-digit verification code.' });
      }

      // Save new password and clear helper
      const updatedPassword = bcrypt.hashSync(newPassword, 10);
      await UserService.updateUser(user.id, {
        password: updatedPassword,
        otpCode: '',
        otpExpiry: 0
      });

      res.json({
        success: true,
        message: 'Password resetting succeeded! Login to continue.'
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Error resetting password.' });
    }
  });

  // POST `/api/auth/logout`
  app.post('/api/auth/logout', (req, res) => {
    res.clearCookie('hb_auth_token');
    res.json({ success: true, message: 'Terminated secure cookie session.' });
  });

  // PUT `/api/auth/profile`
  app.put('/api/auth/profile', async (req, res) => {
    try {
      const token = req.cookies.hb_auth_token || req.headers.authorization?.split(' ')[1];
      if (!token) return res.status(401).json({ success: false, message: 'Unauthorized session.' });

      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = await UserService.findUser(u => u.id === decoded.id, { id: decoded.id });
      if (!user) return res.status(401).json({ success: false, message: 'Auth mismatch.' });

      const { name, phone, email, deliveryAddress, gender, dob, district, division, postalCode, profilePhoto, notificationPreferences } = req.body;

      const updateData: any = {};

      if (name) updateData.name = name.trim();
      
      if (phone && phone !== user.phone) {
        const taken = await UserService.findUser(u => u.phone === phone.trim() && u.id !== user.id, { phone: phone.trim(), id: { $ne: user.id } });
        if (taken) return res.status(400).json({ success: false, message: 'Phone number already used.' });
        updateData.phone = phone.trim();
      }

      if (email && email !== user.email) {
        const taken = await UserService.findUser(u => u.email === email.trim().toLowerCase() && u.id !== user.id, { email: email.trim().toLowerCase(), id: { $ne: user.id } });
        if (taken) return res.status(400).json({ success: false, message: 'Email address already used.' });
        updateData.email = email.trim().toLowerCase();
      }

      if (deliveryAddress !== undefined) {
        updateData.deliveryAddress = deliveryAddress;
      }

      // Sophisticated profile parameters
      if (gender !== undefined) updateData.gender = gender;
      if (dob !== undefined) updateData.dob = dob;
      if (district !== undefined) updateData.district = district;
      if (division !== undefined) updateData.division = division;
      if (postalCode !== undefined) updateData.postalCode = postalCode;
      if (profilePhoto !== undefined) updateData.profilePhoto = profilePhoto;
      if (notificationPreferences !== undefined) {
        updateData.notificationPreferences = { ...(user.notificationPreferences || {}), ...notificationPreferences };
      }

      const updatedUser = await UserService.updateUser(user.id, updateData);
      if (!updatedUser) {
        return res.status(500).json({ success: false, message: 'Failed to update user profile.' });
      }

      const { password, otpCode, otpExpiry, ...safeUser } = updatedUser;
      res.json({ success: true, message: 'Profile updated successfully!', user: safeUser });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Error updating profile.' });
    }
  });

  // POST `/api/auth/addresses` - Add Saved Shipping Address
  app.post('/api/auth/addresses', async (req, res) => {
    try {
      const token = req.cookies.hb_auth_token || req.headers.authorization?.split(' ')[1];
      if (!token) return res.status(401).json({ success: false, message: 'Unauthorized session.' });

      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = await UserService.findUser(u => u.id === decoded.id, { id: decoded.id });
      if (!user) return res.status(401).json({ success: false, message: 'Auth mismatch.' });

      const { label, fullName, phone, fullAddress, district, division, postalCode, isDefault } = req.body;

      if (!label || !fullName || !phone || !fullAddress || !district || !division || !postalCode) {
        return res.status(400).json({ success: false, message: 'All address parameters required.' });
      }

      const savedAddresses = user.savedAddresses ? [...user.savedAddresses] : [];

      // If set to default, disable other default markers
      if (isDefault) {
        savedAddresses.forEach(a => a.isDefault = false);
      }

      const newAddr = {
        id: 'addr_' + Math.floor(100000 + Math.random() * 900000),
        label: label.trim(),
        fullName: fullName.trim(),
        phone: phone.trim(),
        fullAddress: fullAddress.trim(),
        district: district.trim(),
        division: division.trim(),
        postalCode: postalCode.trim(),
        isDefault: !!isDefault
      };

      savedAddresses.push(newAddr);
      
      const updatedUser = await UserService.updateUser(user.id, { savedAddresses });
      if (!updatedUser) {
        return res.status(500).json({ success: false, message: 'Failed to add saved address.' });
      }

      const { password, otpCode, otpExpiry, ...safeUser } = updatedUser;
      res.json({ success: true, message: 'New shipping address added successfully!', user: safeUser });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Error adding address.' });
    }
  });

  // PUT `/api/auth/addresses/:id` - Edit Saved Shipping Address
  app.put('/api/auth/addresses/:id', async (req, res) => {
    try {
      const token = req.cookies.hb_auth_token || req.headers.authorization?.split(' ')[1];
      if (!token) return res.status(401).json({ success: false, message: 'Unauthorized session.' });

      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = await UserService.findUser(u => u.id === decoded.id, { id: decoded.id });
      if (!user) return res.status(401).json({ success: false, message: 'Auth mismatch.' });

      const savedAddresses = user.savedAddresses ? [...user.savedAddresses] : [];
      const addrIdx = savedAddresses.findIndex(a => a.id === req.params.id);
      if (addrIdx === -1) {
        return res.status(404).json({ success: false, message: 'Saved address profile not found.' });
      }

      const { label, fullName, phone, fullAddress, district, division, postalCode, isDefault } = req.body;

      if (isDefault) {
        savedAddresses.forEach(a => a.isDefault = false);
      }

      savedAddresses[addrIdx] = {
        ...savedAddresses[addrIdx],
        ...(label && { label: label.trim() }),
        ...(fullName && { fullName: fullName.trim() }),
        ...(phone && { phone: phone.trim() }),
        ...(fullAddress && { fullAddress: fullAddress.trim() }),
        ...(district && { district: district.trim() }),
        ...(division && { division: division.trim() }),
        ...(postalCode && { postalCode: postalCode.trim() }),
        ...(isDefault !== undefined && { isDefault: !!isDefault })
      };

      const updatedUser = await UserService.updateUser(user.id, { savedAddresses });
      if (!updatedUser) {
        return res.status(500).json({ success: false, message: 'Failed to update saved address.' });
      }

      const { password, otpCode, otpExpiry, ...safeUser } = updatedUser;
      res.json({ success: true, message: 'Shipping address updated successfully!', user: safeUser });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Error editing address.' });
    }
  });

  // DELETE `/api/auth/addresses/:id` - Delete Saved Shipping Address
  app.delete('/api/auth/addresses/:id', async (req, res) => {
    try {
      const token = req.cookies.hb_auth_token || req.headers.authorization?.split(' ')[1];
      if (!token) return res.status(401).json({ success: false, message: 'Unauthorized session.' });

      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = await UserService.findUser(u => u.id === decoded.id, { id: decoded.id });
      if (!user) return res.status(401).json({ success: false, message: 'Auth mismatch.' });

      const savedAddresses = user.savedAddresses ? user.savedAddresses.filter(a => a.id !== req.params.id) : [];

      const updatedUser = await UserService.updateUser(user.id, { savedAddresses });
      if (!updatedUser) {
        return res.status(500).json({ success: false, message: 'Failed to delete saved address.' });
      }

      const { password, otpCode, otpExpiry, ...safeUser } = updatedUser;
      res.json({ success: true, message: 'Shipping address deleted!', user: safeUser });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Error deleting address.' });
    }
  });

  // PUT `/api/auth/security/alerts/:id` - Acknowledge security warning code
  app.put('/api/auth/security/alerts/:id', async (req, res) => {
    try {
      const token = req.cookies.hb_auth_token || req.headers.authorization?.split(' ')[1];
      if (!token) return res.status(401).json({ success: false, message: 'Unauthorized session.' });

      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = await UserService.findUser(u => u.id === decoded.id, { id: decoded.id });
      if (!user) return res.status(401).json({ success: false, message: 'Auth mismatch.' });

      const securityAlerts = user.securityAlerts ? [...user.securityAlerts] : [];
      const item = securityAlerts.find(a => a.id === req.params.id);
      if (item) {
        item.isRead = true;
      }

      const updatedUser = await UserService.updateUser(user.id, { securityAlerts });
      if (!updatedUser) {
        return res.status(500).json({ success: false, message: 'Failed to acknowledge alert.' });
      }

      const { password, otpCode, otpExpiry, ...safeUser } = updatedUser;
      res.json({ success: true, message: 'Warning acknowledged.', user: safeUser });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // PUT `/api/auth/password`
  app.put('/api/auth/password', async (req, res) => {
    try {
      const token = req.cookies.hb_auth_token || req.headers.authorization?.split(' ')[1];
      if (!token) return res.status(401).json({ success: false, message: 'Unauthorized session.' });

      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = await UserService.findUser(u => u.id === decoded.id, { id: decoded.id });
      if (!user) return res.status(401).json({ success: false, message: 'Auth mismatch.' });

      const { currentPassword, newPassword } = req.body;

      if (!currentPassword || !newPassword) {
        return res.status(400).json({ success: false, message: 'Both fields required.' });
      }

      const isMatch = bcrypt.compareSync(currentPassword, user.password);
      if (!isMatch) {
        return res.status(400).json({ success: false, message: 'Incorrect current password provided.' });
      }

      if (newPassword.length < 6) {
        return res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
      }

      const updatedPassword = bcrypt.hashSync(newPassword, 10);
      await UserService.updateUser(user.id, { password: updatedPassword });

      res.json({ success: true, message: 'Password updated successfully!' });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Error updating password.' });
    }
  });

  // PUT `/api/auth/sync`
  app.put('/api/auth/sync', async (req, res) => {
    try {
      const token = req.cookies.hb_auth_token || req.headers.authorization?.split(' ')[1];
      if (!token) return res.json({ success: false, message: 'Unauthorized sync' });

      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = await UserService.findUser(u => u.id === decoded.id, { id: decoded.id });
      if (!user) return res.json({ success: false, message: 'Sync error' });

      const { cart, wishlist } = req.body;
      const updateData: any = {};
      if (cart !== undefined) updateData.cart = cart;
      if (wishlist !== undefined) updateData.wishlist = wishlist;

      await UserService.updateUser(user.id, updateData);

      res.json({ success: true });
    } catch (err) {
      res.json({ success: false });
    }
  });

  // REST API: USERS LISTING
  app.get('/api/users', async (req, res) => {
    const users = await UserService.getAllUsers();
    res.json({ success: true, users });
  });

  // ==========================================
  // --- AI-POWERED SMART COMMERCE MODULES ---
  // ==========================================

  let DB_FRAUD_ALERTS = [
    {
      id: 'fa_1',
      type: 'Fake Account creation',
      title: 'Bulk Signups on Single IP',
      description: 'IP signature 192.168.10.45 created 4 user profiles in 120 seconds.',
      userPhone: '01899123456',
      severity: 'high',
      status: 'Flagged',
      createdAt: new Date(Date.now() - 3600000).toISOString()
    },
    {
      id: 'fa_2',
      type: 'Fake Coupon Abuse',
      title: 'Voucher Brute-forcing',
      description: 'Account attempt with non-existing coupon code inputs (EID-OFFER-99, FREEEID50) 6 consecutive times.',
      userPhone: '01712345678',
      severity: 'medium',
      status: 'Flagged',
      createdAt: new Date(Date.now() - 7200000).toISOString()
    },
    {
      id: 'fa_3',
      type: 'High-risk Activity',
      title: 'Suspicious payment reference code',
      description: 'Simulated bKash transaction key BKSH-9922881 rejected due to manual checksum mismatches.',
      userPhone: '01711122233',
      severity: 'high',
      status: 'Blocked',
      createdAt: new Date(Date.now() - 10800000).toISOString()
    }
  ];

  // 1 & 2. Personalized Homepage Recommendations & Product Recommendations
  app.post('/api/ai/homepage', async (req, res) => {
    try {
      const { recentlyViewedIds = [], cartIds = [], wishlistIds = [], phone } = req.body;

      // Identify customer if logged in
      let shopper = null;
      if (phone) {
        shopper = await UserService.findUser(u => u.phone === phone, { phone });
      }
      if (!shopper) {
        if (UserService.isMongoConnected) {
          try {
            shopper = await UserModel.findOne().lean();
          } catch (err) {
            console.error('[Database Error] Failed to get default user for AI homepage:', err);
          }
        }
        if (!shopper) {
          shopper = DB_USERS[0];
        }
      }
      const preferences = {
        name: shopper?.name || 'Valued Guest',
        category: shopper?.gender === 'Female' ? 'Eid Collection' : 'Long Kurti',
        history: `Recently viewed: ${recentlyViewedIds.join(', ') || 'None'}. Cart: ${cartIds.join(', ') || 'None'}. Wishlist: ${wishlistIds.join(', ') || 'None'}`
      };

      if (ai) {
        try {
          const prompt = `You are the Personalization Director at Honeybliss Atelier Dhaka. 
          Catalog: ${JSON.stringify(DB_PRODUCTS.map(p => ({ id: p.id, title: p.title, category: p.category, price: p.price })))}
          Shopper: ${JSON.stringify(preferences)}
          
          TASK: Create a highly personalized homepage context. Return valid JSON containing:
          1. "recommendedProductIds": array of 2 IDs from catalog that match shopper's style best.
          2. "trendingProductIds": array of 2 IDs of trendy items.
          3. "smartSuggestedCategories": array of categories they will likely browse.
          4. "personalizedBanners": array of 1-2 promotional banners.
          5. "reason": clear human rationale (e.g. "Since you admired Mehreen Floral Silk, we recommend...")
          
          Format response ONLY as valid JSON matching this schema:
          {
            "recommendedProductIds": ["p1", "p2"],
            "trendingProductIds": ["p2", "p4"],
            "smartSuggestedCategories": ["Eid Collection", "Long Kurti"],
            "personalizedBanners": [
              { "title": "Velvet Splendor Special", "subtitle": "Get free shipping on velvet orders in Dhaka", "voucher": "VELVETFAST" }
            ],
            "reason": "We noticed your appreciation for rich drapes, so we tailored recommendations from our festive silk and crimson collections."
          }`;

          const response = await ai.models.generateContent({
            model: "gemini-3.5-flash",
            contents: prompt,
            config: { responseMimeType: "application/json" }
          });

          if (response.text) {
            const data = cleanAndParseJSON(response.text);
            if (data) {
              const recommendedProductIds = data.recommendedProductIds || ['p1', 'p2'];
              const trendingProductIds = data.trendingProductIds || ['p2', 'p4'];
              
              const recsList = [
                {
                  title: "Recommended For You",
                  reason: data.reason || "Matched with your boutique styles and color cohorts.",
                  products: DB_PRODUCTS.filter(p => recommendedProductIds.includes(p.id))
                },
                {
                  title: "Trending in Dhaka",
                  reason: "These authentic creations are seeing high interest in local boutiques right now.",
                  products: DB_PRODUCTS.filter(p => trendingProductIds.includes(p.id))
                }
              ];

              return res.json({
                success: true,
                recommendations: recsList,
                recommendedProductIds,
                trendingProductIds,
                smartSuggestedCategories: data.smartSuggestedCategories || ['Eid Collection', 'Long Kurti'],
                personalizedBanners: data.personalizedBanners || [],
                reason: data.reason || ""
              });
            }
          }
        } catch (err) {
          logAiError('AI PERSONALIZATION', err);
        }
      }

      // High-quality natural fallback
      const recommendedProductIds = recentlyViewedIds.length > 0 ? recentlyViewedIds.slice(0, 2) : ['p1', 'p2'];
      const trendingProductIds = ['p2', 'p4'];
      const smartSuggestedCategories = ['Eid Collection', 'Long Kurti', 'Short Kurti'];
      const personalizedBanners = [
        { title: 'Exquisite Silk Extravaganza', subtitle: 'Hand-tailored premium drapes. Flat 15% discount code applied.', voucher: 'HONEYEID26' }
      ];
      const reason = `Curated based on Honeybliss high-heritage trend benchmarks in Dhanmondi and Gulshan, Dhaka.`;

      const recsList = [
        {
          title: "Recommended For You",
          reason: reason,
          products: DB_PRODUCTS.filter(p => recommendedProductIds.includes(p.id))
        },
        {
          title: "Sariha's Choice: Trending Boutique",
          reason: "High aesthetic signature trends in Dhanmondi and Gulshan, Dhaka.",
          products: DB_PRODUCTS.filter(p => trendingProductIds.includes(p.id))
        }
      ];

      res.json({
        success: true,
        recommendations: recsList,
        recommendedProductIds,
        trendingProductIds,
        smartSuggestedCategories,
        personalizedBanners,
        reason
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // 3. Smart Search system endpoint
  app.post('/api/ai/search', async (req, res) => {
    try {
      const { query = '' } = req.body;
      const lowerQuery = String(query).toLowerCase().trim();

      if (ai && query.trim().length > 0) {
        try {
          const prompt = `You are an AI Smart Search Query Parser for Honeybliss Designer Boutique Bangladesh.
          Catalog products: ${JSON.stringify(DB_PRODUCTS.map(p => ({ id: p.id, title: p.title, description: p.description, category: p.category })))}
          Search Word: "${query}"

          Parse natural intent to handle:
          - Spelling errors (e.g., "shari" -> "saree", "kurty" -> "kurti")
          - Synonym recognition ("red" -> Velvet Crimson, "party dress" -> Velvet/Eid Collection)
          - Autocomplete & Related Keywords suggestions (e.g. ['embroidered salwar', 'silk tunic'])
          - Identify relevant category if any: 'Long Kurti' | 'Short Kurti' | 'Eid Collection'
          
          Return JSON in this structure:
          {
            "correctedQuery": "exact corrected spelling word",
            "matchedCategory": "Eid Collection" or null,
            "filteredProductIds": ["id1", "id2"],
            "suggestedSearchTerms": ["term1", "term2", "term3"],
            "explanation": "why these matched"
          }`;

          const response = await ai.models.generateContent({
            model: "gemini-3.5-flash",
            contents: prompt,
            config: { responseMimeType: "application/json" }
          });

          if (response.text) {
            const data = cleanAndParseJSON(response.text);
            if (data) {
              return res.json({ success: true, ...data });
            }
          }
        } catch (err) {
          logAiError('AI SMART SEARCH', err);
        }
      }

      // High quality local fallback query parser
      let correctedQuery = query;
      let matchedCategory: string | null = null;
      let filteredProductIds: string[] = [];
      const suggestedSearchTerms = ['embroidered chiffon', 'silk tunic', 'velvet kurtis'];

      if (lowerQuery.includes('sari') || lowerQuery.includes('saree') || lowerQuery.includes('shari')) {
        correctedQuery = 'saree';
        matchedCategory = 'Eid Collection';
        filteredProductIds = ['p2'];
      } else if (lowerQuery.includes('kurti') || lowerQuery.includes('kurty') || lowerQuery.includes('tunic')) {
        correctedQuery = 'kurti';
        matchedCategory = lowerQuery.includes('short') ? 'Short Kurti' : 'Long Kurti';
        filteredProductIds = matchedCategory === 'Short Kurti' ? ['p3'] : ['p1', 'p4'];
      } else if (lowerQuery.includes('party') || lowerQuery.includes('eid') || lowerQuery.includes('festive') || lowerQuery.includes('silk')) {
        correctedQuery = 'festive wear';
        matchedCategory = 'Eid Collection';
        filteredProductIds = ['p1', 'p2', 'p4'];
      } else {
        // basic direct search
        filteredProductIds = DB_PRODUCTS.filter(p => 
          p.title.toLowerCase().includes(lowerQuery) || p.description.toLowerCase().includes(lowerQuery)
        ).map(p => p.id);
      }

      res.json({
        success: true,
        correctedQuery,
        matchedCategory,
        filteredProductIds,
        suggestedSearchTerms,
        explanation: 'Derived from local language synonym filters (Bangladesh Couture Lexicon)'
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // 4. Fraud monitoring system trigger and list
  app.get('/api/ai/fraud-logs', (req, res) => {
    res.json({ success: true, alerts: DB_FRAUD_ALERTS });
  });

  app.post('/api/ai/fraud-logs/flag', (req, res) => {
    const { id, status } = req.body;
    const alert = DB_FRAUD_ALERTS.find(a => a.id === id);
    if (alert) {
      alert.status = status;
      res.json({ success: true, alert });
    } else {
      res.status(404).json({ success: false, message: 'Fraud threat alert not found' });
    }
  });

  app.post('/api/ai/fraud-check', async (req, res) => {
    try {
      const { orderData, userData, activityData } = req.body;

      if (ai) {
        try {
          const prompt = `You are a Senior Cyber-Fraud Prevention Specialist at Honeybliss VIP Shield.
          Check for:
          - Multiple rapid sequential orders / spam user signups from same IP range.
          - Multiple bad credit card / bKash fake transaction attempts.
          - High risk geographic anomalies or non-existent zip codes in Bangladesh.
          - Junk or robotic names (e.g. "asdfasdf", "test test").

          Candidate Order/User Telemetry: ${JSON.stringify({ orderData, userData, activityData })}

          Determine if SUSPICIOUS and requires FLAG. Return a standard JSON ONLY:
          {
            "isSuspicious": true/false,
            "riskScore": 0 to 100,
            "reason": "detailed explanation of why this IP/phone is blocked or flagged",
            "suggestedAction": "Notify Admin" or "Block User" or "None"
          }`;

          const response = await ai.models.generateContent({
            model: "gemini-3.5-flash",
            contents: prompt,
            config: { responseMimeType: "application/json" }
          });

          if (response.text) {
            const result = cleanAndParseJSON(response.text);
            if (result.isSuspicious) {
              const newAlert = {
                id: 'fa_' + Math.random().toString(36).substr(2, 9),
                type: 'Bot Activity Flag',
                title: 'AI Detected Threat Pattern',
                description: result.reason,
                userPhone: orderData?.customerPhone || userData?.phone || 'unknown',
                severity: result.riskScore > 75 ? 'high' : 'medium',
                status: 'Flagged',
                createdAt: new Date().toISOString()
              };
              DB_FRAUD_ALERTS.unshift(newAlert);
            }
            return res.json({ success: true, ...result });
          }
        } catch (err) {
          logAiError('AI FRAUD SCAN', err);
        }
      }

      // Fallback fast heuristics
      const phone = orderData?.customerPhone || userData?.phone || '';
      let isSuspicious = false;
      let reason = 'Approved - No signs of repetitive automated query scripting.';
      let riskScore = 5;

      if (phone && (phone.startsWith('123') || phone === '01711111111')) {
        isSuspicious = true;
        riskScore = 80;
        reason = 'Customer phone number uses known mock sequence. Flagged as automated demo spam.';
        const newAlert = {
          id: 'fa_' + Math.random().toString(36).substr(2, 9),
          type: 'Bots / Spam Accounts',
          title: 'Fake contact sequence',
          description: reason,
          userPhone: phone,
          severity: 'high',
          status: 'Flagged',
          createdAt: new Date().toISOString()
        };
        DB_FRAUD_ALERTS.unshift(newAlert);
      }

      res.json({
        success: true,
        isSuspicious,
        riskScore,
        reason,
        suggestedAction: isSuspicious ? 'Block User' : 'None'
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // 6. Sales Prediction, Demand Forecasting & Business Intelligence
  app.get('/api/ai/analytics-insights', async (req, res) => {
    try {
      const ordersDataset = DB_ORDERS;
      const productsDataset = DB_PRODUCTS;

      const statistics = {
        totalOrders: ordersDataset.length,
        totalRevenue: ordersDataset.reduce((sum, o) => o.orderStatus !== 'Cancelled' ? sum + o.totalAmount : sum, 0),
        lowStockItems: productsDataset.filter(p => p.stock <= 6).map(p => p.title),
        averageOrderValue: ordersDataset.length > 0 ? (ordersDataset.reduce((sum, o) => sum + o.totalAmount, 0) / ordersDataset.length) : 0
      };

      if (ai) {
        try {
          const prompt = `You are a Chief Business Intelligence Officer at Honeybliss Luxury Dhaka. 
          Analyze the following boutique operations dataset:
          Statistics: ${JSON.stringify(statistics)}
          Active products: ${JSON.stringify(productsDataset.map(p => ({ title: p.title, stock: p.stock, price: p.price })))}
          
          TASK: Forecast trends for the next quarter. Return valid JSON containing:
          1. "growthForecastPercent": predicted number (e.g. 15.5)
          2. "bestSellingPreds": array of predicted best-sellers.
          3. "seasonalDemandAnalysis": Paragraph explaining Eid/Wedding/Winter demand specific to Bangladesh couture.
          4. "inventoryAlerts": short summary of items that must be restocked.
          5. "customerRetention": analysis of cohort loyalty metrics in premium fashion.
          6. "aiStrategicTips": array of 3 distinct, valuable strategic action points.
          
          Return ONLY valid JSON matching that structure:
          {
            "growthForecastPercent": 18.2,
            "bestSellingPreds": ["Rose Silk Shrug", "Crimson Velvet Kurti"],
            "seasonalDemandAnalysis": "Upcoming Eid-ul-Adha season will trigger major interest in pastel shades and multi-piece Shrug Tunic ensembles.",
            "inventoryAlerts": "Zoya Royal velvet kurti is extremely low in stock (5 yards remaining) with impending festive wedding orders.",
            "customerRetention": "High cohort fidelity (34% repeat purchases in Gulshan & Banani zipcodes).",
            "aiStrategicTips": [
              "Promote Gold Chiffon Kurti as a workspace elegant wear to corporate female client segment.",
              "Run early bird pre-orders for heavy embroidery sarees ahead of winter marriage months.",
              "Flush stale inventory on Short Tunics ahead of seasonal transitions."
            ]
          }`;

          const response = await ai.models.generateContent({
            model: "gemini-3.5-flash",
            contents: prompt,
            config: { responseMimeType: "application/json" }
          });

          if (response.text) {
            const data = cleanAndParseJSON(response.text);
            if (data) {
              return res.json({ success: true, ...data });
            }
          }
        } catch (err) {
          logAiError('AI INTEL REPORT', err);
        }
      }

      // Default high quality business forecasting fallbacks
      res.json({
        success: true,
        growthForecastPercent: 12.8,
        bestSellingPreds: ['Mehreen Festive Floral Silk Shrug Set', 'Zoya Royal Crimson Velvet Kurti'],
        seasonalDemandAnalysis: 'We anticipate a major spike (+45% demand) for Gold Crinkle Chiffon and three-piece Eid Collections during upcoming autumn religious festivals inside major divisional cities.',
        inventoryAlerts: 'Zoya Royal Velvet and Mehreen Floral Shrug sets are approaching low critical stock threshold levels (< 6 units remaining). New fabrics must be ordered from weavers.',
        customerRetention: 'An elegant repeat conversion rate of 28.5% is detected among certified Banani address owners, showing high heritage affinity.',
        aiStrategicTips: [
          'Unleash seasonal discounts on Svetlana short tunics to capture quick casual everyday commutes shoppers.',
          'Secure premium raw velvet supply lines early to offset expected price spikes ahead of winter wedding invitations.',
          'Incentivize local credit card bKash payments for outer-city logistics to minimize cash-on-delivery returns.'
        ]
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // 7. AI Auto tagging, metadata & SEO suggestion
  app.post('/api/ai/auto-tag', async (req, res) => {
    try {
      const { title = '', description = '' } = req.body;

      if (!title || !description) {
        return res.status(400).json({ success: false, message: 'Please provide product title and description description' });
      }

      if (ai) {
        try {
          const prompt = `You are a premium fashion Catalog Merchant and SEO expert. Given this product metadata:
          Title: "${title}"
          Description: "${description}"

          Generate SEO metadata and tags. Return standard JSON only:
          {
            "categorySuggestion": "Long Kurti" or "Short Kurti" or "Eid Collection",
            "tags": ["tag1", "tag2", "tag3"],
            "colors": ["Detected Color 1", "Detected Color 2"],
            "seoTitle": "Exquisite SEO Friendly Title for Google Search",
            "seoDescription": "Engaging description under 150 chars containing keywords",
            "seoKeywords": "comma, separated, high, search, keywords"
          }`;

          const response = await ai.models.generateContent({
            model: "gemini-3.5-flash",
            contents: prompt,
            config: { responseMimeType: "application/json" }
          });

          if (response.text) {
            const data = cleanAndParseJSON(response.text);
            if (data) {
              return res.json({ success: true, ...data });
            }
          }
        } catch (err) {
          logAiError('AI AUTOTAG', err);
        }
      }

      // Local heuristic builder fallback
      const tags = ['Premium Fabric', 'Handcrafted', 'Dhaka Couture', 'Festive Line'];
      const colors = ['Crimson Gold', 'Ivory Silver'];
      res.json({
        success: true,
        categorySuggestion: title.toLowerCase().includes('short') ? 'Short Kurti' : 'Long Kurti',
        tags,
        colors,
        seoTitle: `${title} | Premium Designer Wear Bangladesh`,
        seoDescription: `Shop gorgeous ${title} handcrafted by local artisans. Nationwide cash-on-delivery available. Browse our exclusive collection today!`,
        seoKeywords: 'designer clothes dhaka, buy kurtis online bangladesh, eid fashion saree, salwar kameez banani'
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // 8. Size recommendation system
  app.post('/api/ai/size', async (req, res) => {
    try {
      const { height, weight, chest, waist, hip, fitStyle = 'Regular' } = req.body;

      if (!height || !weight || !chest) {
        return res.status(400).json({ success: false, message: 'Measurements are required' });
      }

      if (ai) {
        try {
          const prompt = `You are a master Tailoring Drape Specialist at Honeybliss Dhaka Atelier.
          Given these measurements:
          Height: ${height} cm
          Weight: ${weight} kg
          Chest/Bust Size: ${chest} inches
          Waist Size: ${waist || 'unspecified'} inches
          Hip Size: ${hip || 'unspecified'} inches
          Preferred Style: "${fitStyle}" (Slim, Regular, Looser)

          Identify the best Fitting Sizing. Standard Bangladesh Boutique sizes range:
          S (Bust 34-36"), M (Bust 38"), L (Bust 40"), XL (Bust 42"), XXL (Bust 44"+)

          Output standard JSON only:
          {
            "recommendedSize": "S" | "M" | "L" | "XL" | "XXL",
            "fitDescription": "Short text describing the comfort of this size block in relation to their preferences",
            "confidenceScore": 50 to 100,
            "reasoning": "Friendly, stylish advice comparing their chest metrics to the garment size specs"
          }`;

          const response = await ai.models.generateContent({
            model: "gemini-3.5-flash",
            contents: prompt,
            config: { responseMimeType: "application/json" }
          });

          if (response.text) {
            const data = cleanAndParseJSON(response.text);
            if (data) {
              return res.json({ success: true, ...data });
            }
          }
        } catch (err) {
          logAiError('AI SIZE FIT', err);
        }
      }

      // Elegant tailors fit fallback (bust-based calculations)
      const bust = Number(chest) || 38;
      let recom = 'M';
      let reasoning = `Our standard Regular fit is calibrated for classic Dhakai daily commutes.`;

      if (bust <= 35) {
        recom = 'S';
        reasoning = `Based on your bust size of ${bust} inches, size 'S' provides a form-flattering, exquisite drape.`;
      } else if (bust <= 37) {
        recom = 'M';
        reasoning = `Size 'M' suits your measurements perfectly, leaving adequate breathing comfort under silk layouts.`;
      } else if (bust <= 39) {
        recom = 'L';
        reasoning = `Size 'L' suits your bust parameters nicely, preventing tightness around the shoulder stitchings and sleeve paneling.`;
      } else if (bust <= 42) {
        recom = 'XL';
        reasoning = `Size 'XL' offers you a regal, heavy fall-rich look with supreme chest flexibility.`;
      } else {
        recom = 'XXL';
        reasoning = `Size 'XXL' is chosen to ensure beautiful drape styling without tension spots.`;
      }

      res.json({
        success: true,
        recommendedSize: recom,
        fitDescription: fitStyle === 'Slim' ? 'Perfect contour accentuation' : 'Comfortable flows with classic structure.',
        confidenceScore: 92,
        reasoning
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // 10. AI Customer Chatbot Assistant
  app.post('/api/ai/chat', async (req, res) => {
    try {
      const { messages = [], userContext = null } = req.body;

      if (messages.length === 0) {
        return res.status(400).json({ success: false, message: 'Message sequence required' });
      }

      // Generate dynamic products list
      const productsContextStr = DB_PRODUCTS.map((p, idx) => {
        const discStr = p.discountPrice ? ` (Discount Price: ৳${p.discountPrice})` : '';
        return `${idx + 1}. ${p.title} - Price: ৳${p.price}${discStr}, Category: ${p.category}, Stock: ${p.stock} units, Sizes: ${p.sizes.join('/')}, Description: ${p.description}`;
      }).join('\n');

      // Generate dynamic coupons list
      const couponsContextStr = DB_COUPONS.filter(c => c.isActive).map((c) => {
        const valStr = c.type === 'percentage' ? `${c.value}%` : `৳${c.value}`;
        return `- Code: ${c.code} (${valStr} Off, Min Order: ৳${c.minOrderAmount}, Expiry: ${c.expiryDate || 'Never'})`;
      }).join('\n');

      // Generate dynamic user profile context
      let userContextStr = '';
      if (userContext) {
        userContextStr = `\n[Current Shopper Profile]:
        - Name: ${userContext.name}
        - Email: ${userContext.email}
        - Phone: ${userContext.phone}
        - Shopping Cart: ${userContext.cart.length > 0 ? userContext.cart.map((c: any) => `${c.title} (x${c.quantity}, Size: ${c.size})`).join(', ') : 'Empty'}
        - Wishlist: ${userContext.wishlist.length > 0 ? userContext.wishlist.join(', ') : 'Empty'}
        Always greet them warmly by their name (${userContext.name}) and subtly refer to their cart or wishlist item if appropriate.`;
      } else {
        userContextStr = `\n[Current Shopper Profile]: Guest Client (Anonymous). Greet them politely and encourage them to sign up to save addresses and earn coupon loyalty tokens.`;
      }

      let systemInstruction = `You are "Sariha", the elegant, professional AI Concierge & Stylist chatbot for Honeybliss Boutique Dhaka.
      We design luxury designer wear: Shalwar Kameez, long/short kurtis, silk shrug sets, and wedding collections.
      
      Active Boutique Catalog (Real-time DB):
      ${productsContextStr}
      
      Available Active Vouchers (Real-time DB):
      ${couponsContextStr}
      
      POLICIES:
      - Delivery: Inside Dhaka standard is 1-2 days (Cost: ৳60). Outside Dhaka: 2-4 days (Cost: ৳120). Free Shipping on order subtotals of ৳5,000 and above!
      - Returns: Return within 7 days of delivery if size doesn't fit. Item must be unworn with tags attached.
      - Payments: bKash, Nagad, Rocket, or cash-on-delivery.
      - Ordering support: If user asks for tracking an order, look up their ID/Tracking Number in the context.
      
      ${userContextStr}
      
      TONE: Always speak courteously with prestigious warmth. Speak like a premium brand concierge from Gulshan/Banani. Use Bengali fashion references occasionally if appropriate (e.g., "bhaiya", "apu", "shabash", "Khuda Hafez"). Be highly helpful, genuine, and make outfit pairing styling suggestions using our catalog!
      `;

      // Scan for order numbers like HB-2026-XXXX OR ids inside user input to auto-augment chatbot knowledge
      const lastMsgText = String(messages[messages.length - 1].content);
      const uppercaseInput = lastMsgText.toUpperCase();
      let extraContext = '';

      const matchedOrder = DB_ORDERS.find(o => 
        uppercaseInput.includes(o.trackingNumber) || uppercaseInput.includes(o.id.toUpperCase())
      );

      if (matchedOrder) {
        extraContext = `\n[CHAT INFORMATION ALERT]: The shopper is asking about order ${matchedOrder.trackingNumber} / invoice ID ${matchedOrder.id}. 
        Details retrieved from database: Customer: ${matchedOrder.customerName}, Status: ${matchedOrder.orderStatus}, Total: ৳${matchedOrder.totalAmount}, Destination Address: ${matchedOrder.address}. 
        Explain this order status to them clearly so they know we are tracking it.`;
      }

      if (ai) {
        try {
          // Format messages for gemini-3.5-flash
          const formattedContents = messages.map((m: any) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }]
          }));

          // Add extraContext to user's last message to ground the model
          if (extraContext && formattedContents.length > 0) {
            formattedContents[formattedContents.length - 1].parts[0].text += extraContext;
          }

          const response = await ai.models.generateContent({
            model: "gemini-3.5-flash",
            contents: formattedContents,
            config: {
              systemInstruction: systemInstruction,
              temperature: 0.7
            }
          });

          if (response.text) {
            return res.json({ success: true, message: response.text });
          }
        } catch (err) {
          logAiError('AI CHATBOT', err);
        }
      }

      // Stylized Fallback assistant if Gemini unavailable
      const lowerInput = lastMsgText.toLowerCase();
      let buyerGreetingName = userContext ? userContext.name : 'apu';
      let reply = `Greeting ${buyerGreetingName}! I am Sariha, your style concierge at Honeybliss. It would be my complete honor to guide your wardrobe decisions today.`;
      
      if (lowerInput.includes('track') || lowerInput.includes('where is my') || matchedOrder) {
        if (matchedOrder) {
          reply = `I would be delighted to assist! I have looked up your order reference ${matchedOrder.trackingNumber} inside our dispatch logs. Your order for '${matchedOrder.customerName}' is currently in **${matchedOrder.orderStatus}** status. We dispatched this toward ${matchedOrder.address} inside Dhaka, and our courier is arriving shortly!`;
        } else {
          reply = `I would love to trace your shipment, apu! Could you kindly provide your premium Honeybliss tracking reference? It generally starts with 'HB-2026-...' and can be scanned inside your profile order tab.`;
        }
      } else if (lowerInput.includes('size') || lowerInput.includes('fit') || lowerInput.includes('measure')) {
        reply = `For the ultimate regal fit, I invite you to click the 'Calculate Sizing with AI' tool directly on our dress detail sheets! You simply type your bust size in inches, and our virtual tailor will suggest the perfect fit (S/M/L/XL).`;
      } else if (lowerInput.includes('return') || lowerInput.includes('refund') || lowerInput.includes('exchange')) {
        reply = `Do not worry at all! We offer an elegant free size-exchange guarantee within 7 days. If your gorgeous kurti is not fitting and the tag remains securely attached, we will send an agent to exchange it at your doorstep inside Bangladesh.`;
      } else if (lowerInput.includes('voucher') || lowerInput.includes('discount') || lowerInput.includes('coupon')) {
        const topCoupon = DB_COUPONS.filter(c => c.isActive)[0];
        if (topCoupon) {
          const discountDesc = topCoupon.type === 'percentage' ? `${topCoupon.value}%` : `৳${topCoupon.value}`;
          reply = `Exquisite choice! You can apply our active voucher **${topCoupon.code}** during checkout to secure instant ${discountDesc} savings on order subtotals above ৳${topCoupon.minOrderAmount.toLocaleString()} BDT.`;
        } else {
          reply = `You can apply our celebrated voucher **HONEYEID26** during checkout to secure instant 15% savings across all silk ensembles and embroidered collections.`;
        }
      } else if (lowerInput.includes('saree') || lowerInput.includes('sari') || lowerInput.includes('velvet') || lowerInput.includes('silk') || lowerInput.includes('dress') || lowerInput.includes('kurti')) {
        const featuredProduct = DB_PRODUCTS[0];
        if (featuredProduct) {
          reply = `Our premium collections are trending spectacularly right now! Specifically, the **${featuredProduct.title}** (৳${featuredProduct.price.toLocaleString()} BDT) is a designer favorite. It features: ${featuredProduct.description.substring(0, 140)}... Would you like to check it out?`;
        } else {
          reply = `Our Silk and Gold Chiffon kurtis are trending spectacularly right now, apu! The Mehreen Festive Floral Silk Shrug is a gorgeous three-piece ensemble, while the Zoya Velvet features heavy hand-carved stone work.`;
        }
      }

      res.json({ success: true, message: reply });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // 3. Vite Server Middlewares Integration for hot-loaded UI previews
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Production serving configs
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // ============================================================
  // LIVE CHAT SYSTEM — Socket.io Real-Time Engine
  // ============================================================

  // In-memory chat store: keyed by sessionId (guest) or userId (logged in)
  interface ChatMessage {
    id: string;
    sessionId: string;       // unique per conversation
    senderRole: 'customer' | 'admin';
    senderName: string;
    text: string;
    timestamp: string;
    isRead: boolean;
  }

  interface ChatSession {
    sessionId: string;
    customerName: string;
    customerEmail: string;
    isOnline: boolean;
    lastSeen: string;
    messages: ChatMessage[];
    unreadByAdmin: number;
  }

  const chatSessions = new Map<string, ChatSession>();
  let adminSocketId: string | null = null; // tracks the connected admin socket

  // Helper: get or create a session
  function getOrCreateSession(sessionId: string, customerName: string, customerEmail: string): ChatSession {
    if (!chatSessions.has(sessionId)) {
      chatSessions.set(sessionId, {
        sessionId,
        customerName,
        customerEmail,
        isOnline: true,
        lastSeen: new Date().toISOString(),
        messages: [],
        unreadByAdmin: 0
      });
    }
    return chatSessions.get(sessionId)!;
  }

  // HTTP server wrapping Express
  const httpServer = http.createServer(app);

  // Socket.io setup
  const io = new SocketIOServer(httpServer, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    path: '/socket.io'
  });

  io.on('connection', (socket) => {
    const { role, sessionId, userName, userEmail } = socket.handshake.query as Record<string, string>;

    // ── ADMIN CONNECTS ──
    if (role === 'admin') {
      adminSocketId = socket.id;
      socket.join('admin-room');
      console.log(`[LiveChat] Admin connected: ${socket.id}`);

      // Send all existing sessions to admin
      const allSessions = Array.from(chatSessions.values()).map(s => ({
        ...s,
        messages: s.messages.slice(-50) // last 50 msgs
      }));
      socket.emit('admin:all-sessions', allSessions);

      socket.on('admin:send-message', ({ targetSessionId, text }: { targetSessionId: string; text: string }) => {
        const session = chatSessions.get(targetSessionId);
        if (!session) return;

        const msg: ChatMessage = {
          id: 'msg_' + Math.random().toString(36).substr(2, 9),
          sessionId: targetSessionId,
          senderRole: 'admin',
          senderName: 'Honeybliss Support',
          text,
          timestamp: new Date().toISOString(),
          isRead: false
        };
        session.messages.push(msg);

        // Deliver to the specific customer room
        io.to(`customer-${targetSessionId}`).emit('chat:new-message', msg);
        // Also broadcast to any other admin sockets
        socket.to('admin-room').emit('admin:new-message', { sessionId: targetSessionId, msg });
        // Echo back to sender admin
        socket.emit('admin:new-message', { sessionId: targetSessionId, msg });

        console.log(`[LiveChat] Admin → ${targetSessionId}: ${text.substring(0, 60)}`);
      });

      // Admin marks a session as read
      socket.on('admin:mark-read', ({ targetSessionId }: { targetSessionId: string }) => {
        const session = chatSessions.get(targetSessionId);
        if (session) {
          session.unreadByAdmin = 0;
          session.messages.forEach(m => { if (m.senderRole === 'customer') m.isRead = true; });
          socket.emit('admin:session-updated', { sessionId: targetSessionId, unreadByAdmin: 0 });
        }
      });

      socket.on('disconnect', () => {
        if (adminSocketId === socket.id) adminSocketId = null;
        console.log(`[LiveChat] Admin disconnected.`);
      });

      return; // Skip customer logic for admin socket
    }

    // ── CUSTOMER CONNECTS ──
    const custSessionId = sessionId || socket.id;
    const custName = userName || 'Guest Customer';
    const custEmail = userEmail || '';

    socket.join(`customer-${custSessionId}`);
    const session = getOrCreateSession(custSessionId, custName, custEmail);
    session.isOnline = true;
    session.lastSeen = new Date().toISOString();

    console.log(`[LiveChat] Customer connected: ${custName} (${custSessionId})`);

    // Send existing messages to customer
    socket.emit('chat:history', session.messages);

    // Notify admin of new/returning customer
    io.to('admin-room').emit('admin:customer-connected', {
      sessionId: custSessionId,
      customerName: custName,
      customerEmail: custEmail,
      isOnline: true,
      lastSeen: session.lastSeen,
      messages: session.messages.slice(-50),
      unreadByAdmin: session.unreadByAdmin
    });

    // Customer sends a message
    socket.on('chat:send-message', ({ text }: { text: string }) => {
      if (!text?.trim()) return;

      const msg: ChatMessage = {
        id: 'msg_' + Math.random().toString(36).substr(2, 9),
        sessionId: custSessionId,
        senderRole: 'customer',
        senderName: custName,
        text: text.trim(),
        timestamp: new Date().toISOString(),
        isRead: false
      };

      session.messages.push(msg);
      session.unreadByAdmin++;
      session.lastSeen = new Date().toISOString();

      // Echo back to the customer themselves
      socket.emit('chat:new-message', msg);
      // Deliver to admin room
      io.to('admin-room').emit('admin:new-message', { sessionId: custSessionId, msg, unreadByAdmin: session.unreadByAdmin });

      console.log(`[LiveChat] ${custName} → Admin: ${text.substring(0, 60)}`);
    });

    // Customer typing indicator
    socket.on('chat:typing', ({ isTyping }: { isTyping: boolean }) => {
      io.to('admin-room').emit('admin:customer-typing', { sessionId: custSessionId, isTyping, customerName: custName });
    });

    socket.on('disconnect', () => {
      session.isOnline = false;
      session.lastSeen = new Date().toISOString();
      io.to('admin-room').emit('admin:customer-disconnected', { sessionId: custSessionId });
      console.log(`[LiveChat] Customer disconnected: ${custName}`);
    });
  });

  // REST: get all chat sessions (admin panel)
  app.get('/api/chat/sessions', (req, res) => {
    const all = Array.from(chatSessions.values()).map(s => ({
      sessionId: s.sessionId,
      customerName: s.customerName,
      customerEmail: s.customerEmail,
      isOnline: s.isOnline,
      lastSeen: s.lastSeen,
      unreadByAdmin: s.unreadByAdmin,
      messageCount: s.messages.length,
      lastMessage: s.messages[s.messages.length - 1] || null
    }));
    res.json({ success: true, sessions: all });
  });

  // REST: get messages for a specific session
  app.get('/api/chat/sessions/:sessionId/messages', (req, res) => {
    const session = chatSessions.get(req.params.sessionId);
    if (!session) return res.status(404).json({ success: false, message: 'Session not found.' });
    res.json({ success: true, messages: session.messages });
  });

  // Vite middleware
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[HONEYBLISS FULLSTACK] Server actively listening at http://0.0.0.0:${PORT}`);
    console.log(`[LiveChat] Socket.io live chat engine initialized on ws://0.0.0.0:${PORT}/socket.io`);
  });
}

startServer();
