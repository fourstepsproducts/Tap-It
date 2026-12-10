const mongoose = require('mongoose');

const InvestmentTransactionSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true }, // Appwrite document $id
    userId: { type: String, required: true, index: true },
    investmentId: { type: String, required: true, index: true },
    type: { type: String, required: true, enum: ['buy', 'sell'] },
    amount: { type: Number, required: true },
    pricePerUnit: { type: Number, default: 0 },
    quantity: { type: Number, default: 0 },
    dateTime: { type: Date, default: Date.now },
    note: { type: String, default: null },
  },
  {
    timestamps: true,
    _id: false,
  }
);

InvestmentTransactionSchema.index({ userId: 1, dateTime: -1, _id: -1 });
InvestmentTransactionSchema.index({ investmentId: 1, dateTime: -1, _id: -1 });

module.exports =
  mongoose.models.InvestmentTransaction ||
  mongoose.model('InvestmentTransaction', InvestmentTransactionSchema);
