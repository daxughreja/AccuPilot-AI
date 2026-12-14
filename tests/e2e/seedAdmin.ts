import mongoose from 'mongoose';
import { User } from '../../backend/src/models/User.js';
import { hashPassword } from '../../backend/src/utils/crypto.js';

const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27098/accupilot_e2e';

async function main() {
  await mongoose.connect(mongoUri);
  const existing = await User.findOne({ email: 'superadmin@accupilot.local' });
  if (!existing) {
    const passwordHash = await hashPassword('SuperAdmin123!');
    await User.create({
      email: 'superadmin@accupilot.local',
      passwordHash,
      fullName: 'E2E Super Admin',
      userType: 'SUPER_ADMIN',
      isActive: true,
      emailVerified: true,
      sessionVersion: 1,
    });
  }
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
