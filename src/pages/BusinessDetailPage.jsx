import { useState } from 'react';
import ResponsiveTabs from '../components/ResponsiveTabs';
import { Link, useParams } from 'react-router-dom';
import Image from '../components/Image';
import Badge from '../components/Badge';
import StarRating from '../components/StarRating';
import Spinner from '../components/Spinner';
import ReviewsSection from '../components/ReviewsSection';
import ProductCard from '../components/ProductCard';
import ServiceCard from '../components/ServiceCard';
import ShareTools from '../components/ShareTools';
import { NotFoundState, ErrorState, LoadingState, EmptyState } from '../components/PageState';
import useDocument from '../hooks/useDocument';
import useAsync from '../hooks/useAsync';
import useStartConversation from '../hooks/useStartConversation';
import { getBusiness } from '../services/businessService';
import { getProductsByBusiness } from '../services/productService';
import { getServicesByBusiness } from '../services/serviceService';
import { getReviewsForBusiness } from '../services/reviewService';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import Icon from '../components/Icon';

export default function BusinessDetailPage() {
  const { id } = useParams();
  const { data: business, loading, error, notFound, retry } = useDocument(getBusiness, id, []);
  const [tab, setTab] = useState('products');
  // Cap storefront tabs to a modest slice (36 items) so opening a business with
  // hundreds of listings never downloads the whole catalogue on a phone.
  // Seller dashboard / PromotionsTab call the same services without `count` and
  // keep their larger defaults (150). Reviews are fetched lazily ONLY when the
  // Reviews tab is open — the header rating uses business.rating / reviewCount.
  const products = useAsync(() => getProductsByBusiness(id, 36), [id]);
  const services = useAsync(() => getServicesByBusiness(id, 36), [id]);
  const reviews = useAsync(
    () => (tab === 'reviews' ? getReviewsForBusiness(id, 50) : Promise.resolve([])),
    [id, tab]
  );
  const { user } = useAuth();
  const { showToast } = useToast();
  const { start: startConversation, starting: startingConversation } = useStartConversation();

  if (loading) return <LoadingState />;
  if (error) return <ErrorState message={error} onRetry={retry} />;
  if (notFound) {
    return (
      <div className="container page">
        <NotFoundState title="Business not found" message="This business does not exist or may have been removed." />
      </div>
    );
  }

  const location = [business.city, business.region, business.country].filter(Boolean).join(', ');
  const contact = () => {
    startConversation(business.ownerId, {
      otherName: business.name || 'Business',
      otherPhoto: business.logo || '',
    });
  };

  // Stored aggregate fields maintained by reviewService.recomputeAggregates —
  // avoids fetching all reviews just to draw the header stars.
  const reviewList = reviews.data || [];
  const averageRating = Number(business.rating) || 0;
  const totalReviews = Number(business.reviewCount) || 0;

  return (
    <div className="container page">
      <div className="mt-8 mb-16">
        <Link to="/businesses" className="section__link"><Icon name="arrowLeft" size={15} /> Back to Businesses</Link>
      </div>

      {/* Profile hero */}
      <div className="profile-hero">
        <div className="profile-hero__inner">
          {business.logo ? (
            <Image src={business.logo} alt={business.name} preset="avatar" className="avatar avatar--xl" />
          ) : (
            <div className="avatar avatar--xl avatar--text">{business.name?.[0] || 'B'}</div>
          )}
          <div>
            <h1 className="profile-hero__name">{business.name || 'Unnamed business'}</h1>
            <div className="flex items-center gap-8 flex-wrap">
              {business.category && <Badge tone="info">{business.category}</Badge>}
              {business.isVerified && <Badge tone="success"><Icon name="check" size={12} strokeWidth={2.6} /> Verified</Badge>}
              {location && <span className="profile-hero__meta"><Icon name="location" size={14} /> {location}</span>}
            </div>
            <div className="mt-8">
              <StarRating rating={averageRating} count={totalReviews} />
            </div>
          </div>
          <div className="profile-hero__actions">
            <Link to={`/quotations/request?businessId=${business.id}`} className="btn btn--primary">
              <Icon name="clipboard" size={16} /> Request Quotation
            </Link>
            <button type="button" className="btn btn--outline" onClick={contact} disabled={startingConversation}>
              {startingConversation ? 'Opening…' : <><Icon name="chat" size={16} /> Contact</>}
            </button>
          </div>
        </div>
      </div>

      {/* Description */}
      {business.description && (
        <div className="panel mt-16">
          <h2 className="panel__title">About</h2>
          <p>{business.description}</p>
        </div>
      )}

      <div className="panel mt-16 storefront-share-panel">
        <h2 className="panel__title">Share this storefront</h2>
        <p className="text-muted">Send the store link to customers, or download its QR code for posters and packaging.</p>
        <ShareTools
          url={`/share/business/${business.id}`}
          title={`${business.name || 'Business'} store`}
          description={business.description || `Visit ${business.name || 'this business'} on Seedwel Hub.`}
          showQr
        />
      </div>

      {/* Contact details */}
      <div className="panel mt-16">
        <h2 className="panel__title">Contact &amp; Details</h2>
        <dl className="kv">
          {business.phone && (<><dt>Phone</dt><dd>{business.phone}</dd></>)}
          {business.email && (<><dt>Email</dt><dd>{business.email}</dd></>)}
          {business.website && (<><dt>Website</dt><dd><a href={business.website} target="_blank" rel="noreferrer">{business.website}</a></dd></>)}
          {business.whatsapp && (<><dt>WhatsApp</dt><dd>{business.whatsapp}</dd></>)}
          {business.address && (<><dt>Address</dt><dd>{business.address}</dd></>)}
          {business.registrationNumber && (<><dt>Reg. No.</dt><dd>{business.registrationNumber}</dd></>)}
          {business.category && (<><dt>Category</dt><dd>{business.category}</dd></>)}
        </dl>
      </div>

      {/* Tabs: products / services / reviews */}
      <ResponsiveTabs label="Business profile sections" selectedKey={tab} className="mt-16">
        <button type="button" aria-pressed={tab === 'products'} className={`tabs__tab ${tab === 'products' ? 'active' : ''}`} onClick={() => setTab('products')}>
          Products
        </button>
        <button type="button" aria-pressed={tab === 'services'} className={`tabs__tab ${tab === 'services' ? 'active' : ''}`} onClick={() => setTab('services')}>
          Services
        </button>
        <button type="button" aria-pressed={tab === 'reviews'} className={`tabs__tab ${tab === 'reviews' ? 'active' : ''}`} onClick={() => setTab('reviews')}>
          Reviews {totalReviews ? ` (${totalReviews})` : ''}
        </button>
      </ResponsiveTabs>

      {tab === 'products' && (
        <>
          {products.loading && <Spinner size="sm" />}
          {products.error && <ErrorState message={products.error} onRetry={products.retry} />}
          {!products.loading && !products.error && products.data?.length === 0 && (
            <EmptyState title="No products yet" message="This business hasn't listed any products." />
          )}
          {!products.loading && !products.error && products.data?.length > 0 && (
            <div className="grid grid--products">
              {products.data.map((p) => <ProductCard key={p.id} product={p} />)}
            </div>
          )}
        </>
      )}

      {tab === 'services' && (
        <>
          {services.loading && <Spinner size="sm" />}
          {services.error && <ErrorState message={services.error} onRetry={services.retry} />}
          {!services.loading && !services.error && services.data?.length === 0 && (
            <EmptyState title="No services yet" message="This business hasn't listed any services." />
          )}
          {!services.loading && !services.error && services.data?.length > 0 && (
            <div className="grid grid--services">
              {services.data.map((s) => <ServiceCard key={s.id} service={s} />)}
            </div>
          )}
        </>
      )}

      {tab === 'reviews' && (
        <>
          {reviews.loading && <Spinner size="sm" />}
          {!reviews.loading && reviews.error && (
            <ErrorState message={reviews.error} onRetry={reviews.retry} />
          )}
          {!reviews.loading && !reviews.error && (
            <ReviewsSection businessId={id} reviews={reviewList} onChanged={reviews.retry} />
          )}
        </>
      )}
    </div>
  );
}
