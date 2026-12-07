 
import nodemailer from 'nodemailer';
import {appendFileSync} from 'node:fs';
nodemailer.createTransport=()=>({sendMail:async mail=>{appendFileSync(process.env.TEST_MAIL_FILE,JSON.stringify(mail)+'\n');return {accepted:[mail.to]};},close(){}});
